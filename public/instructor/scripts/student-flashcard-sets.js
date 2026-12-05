/**
 * Instructor "Student Flashcard Sets" moderation page (#696).
 * Browse all student-created sets for the course, drill into one, and
 * flag/approve/re-flag individual cards.
 */

let courseIdCache = null;
let courseIdPromise = null;
let currentSets = [];
let currentDetailSetId = null;
let currentDetailTitle = '';
let currentDetailCards = [];
let flagModalCardId = null;
let flagModalMode = 'flag'; // 'flag' | 'reflag'
let practiceCards = [];
let practiceOriginalOrder = [];
let practiceShuffleEnabled = false;
let practiceIndex = 0;
let practiceFlipped = false;
let practiceHasFlippedOnce = false;

/** Escapes quotes too (not just the textContent->innerHTML trick's
 * &, <, >) since callers also interpolate this into double-quoted HTML
 * attributes, not just element text content. */
function escapeHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function getCurrentCourseId() {
    if (courseIdCache !== null) return courseIdCache;
    if (courseIdPromise) return courseIdPromise;
    courseIdPromise = fetchCourseId();
    courseIdCache = await courseIdPromise;
    return courseIdCache;
}

async function fetchCourseId() {
    const urlParams = new URLSearchParams(window.location.search);
    const fromUrl = urlParams.get('courseId');
    const fromStorage = localStorage.getItem('selectedCourseId');
    if (fromUrl) {
        if (fromUrl !== fromStorage) localStorage.setItem('selectedCourseId', fromUrl);
        return fromUrl;
    }
    if (fromStorage) return fromStorage;

    try {
        const userId = getCurrentInstructorId();
        if (!userId) return null;
        const apiEndpoint = (typeof isTA === 'function' && isTA())
            ? `/api/courses/ta/${userId}`
            : `/api/onboarding/instructor/${userId}`;
        const response = await fetch(apiEndpoint, { credentials: 'include' });
        if (!response.ok) return null;
        const result = await response.json();
        const courses = (typeof isTA === 'function' && isTA())
            ? (result.data || [])
            : (result.data?.courses || []);
        return courses[0]?.courseId || null;
    } catch (error) {
        console.error('Error resolving course ID:', error);
        return null;
    }
}

function getReasonLabel(reason) {
    const labels = {
        incorrect: 'Incorrect',
        inappropriate: 'Inappropriate',
        unclear: 'Unclear',
        confusing: 'Confusing',
        typo: 'Typo/Error'
    };
    return labels[reason] || reason;
}

/** Cards hidden by the author never reach this page at all (filtered
 * server-side), so a plain card needs no badge - only a flag/resubmission
 * in progress is worth calling out. */
function cardStatusBadge(card) {
    if (card.flag) {
        if (card.flag.status === 'pending') return '<span class="sfs-badge sfs-badge-flagged">Flagged - hidden</span>';
        if (card.flag.status === 'resubmitted') return '<span class="sfs-badge sfs-badge-pending-review">Resubmitted - needs re-review</span>';
    }
    return '';
}

function reportBadge(card) {
    const count = (card.reports || []).length;
    if (count === 0) return '';
    const openCount = card.openReportCount || 0;
    const latest = card.reports[card.reports.length - 1];
    const resolutionText = latest.resolution ? ` - author ${latest.resolution}` : '';
    return `<span class="sfs-badge sfs-badge-reported" title="Peer-reported, read-only">Reported ${count}x (${openCount} open)${escapeHtml(resolutionText)}</span>`;
}

async function loadCourseName() {
    const nameEl = document.getElementById('sfs-course-name');
    try {
        const courseId = await getCurrentCourseId();
        if (!courseId) {
            nameEl.textContent = 'No course selected';
            return;
        }
        const response = await fetch(`/api/courses/${encodeURIComponent(courseId)}`, { credentials: 'include' });
        const result = await response.json();
        if (!result.success) throw new Error(result.message || 'Unable to load course');
        nameEl.textContent = result.data?.name || result.data?.courseName || courseId;
    } catch (error) {
        console.error('Error loading course name:', error);
        nameEl.textContent = 'Unable to load course name';
    }
}

async function loadSetList() {
    const loading = document.getElementById('sfs-loading');
    const empty = document.getElementById('sfs-empty');
    const list = document.getElementById('sfs-set-list');
    loading.style.display = 'block';
    empty.style.display = 'none';
    list.innerHTML = '';

    try {
        const courseId = await getCurrentCourseId();
        if (!courseId) return;
        const response = await fetch(`/api/student-flashcard-sets/instructor?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
        const result = await response.json();
        if (!result.success) throw new Error(result.message || 'Failed to load sets');

        currentSets = result.data || [];
        if (currentSets.length === 0) {
            empty.style.display = 'block';
            return;
        }
        list.innerHTML = currentSets.map(renderSetSummaryCard).join('');
    } catch (error) {
        console.error('Error loading student flashcard sets:', error);
        showNotification('Unable to load student flashcard sets', 'error');
    } finally {
        loading.style.display = 'none';
    }
}

function renderSetSummaryCard(set) {
    const flaggedCount = set.cards.filter(card => card.flag && card.flag.status !== 'resolved').length;
    const reportedCount = set.cards.filter(card => (card.reports || []).length > 0).length;
    return `
        <div class="sfs-set-card sfs-set-card-with-action" data-set-id="${escapeHtml(set.setId)}" onclick="openSetDetail('${escapeHtml(set.setId)}')">
            <div class="sfs-set-card-main">
                <div class="sfs-set-card-title">${escapeHtml(set.title)}</div>
                <div class="sfs-set-card-meta">
                    <span>By ${escapeHtml(set.authorName)}</span>
                    <span>${escapeHtml(set.unitNames.join(', '))}</span>
                    <span>${set.cards.length} card${set.cards.length === 1 ? '' : 's'}</span>
                    ${set.isAnonymous ? '<span class="sfs-badge">Anonymous to peers</span>' : ''}
                    ${flaggedCount > 0 ? `<span class="sfs-badge sfs-badge-flagged">${flaggedCount} needs attention</span>` : ''}
                    ${reportedCount > 0 ? `<span class="sfs-badge sfs-badge-reported">${reportedCount} reported</span>` : ''}
                </div>
            </div>
            <button type="button" class="primary-button sfs-set-card-practice-btn" onclick="event.stopPropagation(); viewSetFromList('${escapeHtml(set.setId)}')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                View
            </button>
        </div>
    `;
}

/** Jumps straight to the practice carousel from the list, skipping the
 * manual "open detail, then click View" steps - reuses openSetDetail so the
 * detail view (and its card list) is still populated underneath, in case
 * the instructor backs out of practice. */
async function viewSetFromList(setId) {
    await openSetDetail(setId);
    startPractice();
}

async function openSetDetail(setId) {
    currentDetailSetId = setId;
    document.getElementById('sfs-list-view').style.display = 'none';
    document.getElementById('sfs-detail-view').style.display = 'block';
    await loadSetDetail();
}

async function loadSetDetail() {
    try {
        const courseId = await getCurrentCourseId();
        const response = await fetch(`/api/student-flashcard-sets/instructor/${encodeURIComponent(currentDetailSetId)}?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
        const result = await response.json();
        if (!result.success) throw new Error(result.message || 'Failed to load set');

        const set = result.data;
        currentDetailTitle = set.title;
        currentDetailCards = set.cards || [];
        document.getElementById('sfs-detail-title').textContent = set.title;
        document.getElementById('sfs-detail-meta').textContent =
            `By ${set.authorName} - ${set.unitNames.join(', ')}${set.isAnonymous ? ' - Anonymous to peers' : ''}`;
        document.getElementById('sfs-card-list').innerHTML = set.cards.map(renderCardRow).join('');
    } catch (error) {
        console.error('Error loading set detail:', error);
        showNotification('Unable to load this set', 'error');
    }
}

function renderCardRow(card) {
    let actions = '';
    if (card.flag && card.flag.status === 'resubmitted') {
        actions = `
            <button type="button" class="primary-button" onclick="approveCard('${escapeHtml(card.cardId)}')">Approve</button>
            <button type="button" class="secondary-button" onclick="openFlagModal('${escapeHtml(card.cardId)}', 'reflag')">Re-flag</button>
        `;
    } else if (!card.flag || card.flag.status === 'resolved') {
        actions = `
            <button type="button" class="sfs-flag-icon-btn" aria-label="Flag as incorrect" title="Flag as incorrect" onclick="openFlagModal('${escapeHtml(card.cardId)}', 'flag')">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path><line x1="4" y1="22" x2="4" y2="3"></line></svg>
            </button>
        `;
    }

    return `
        <div class="sfs-card-row" data-card-id="${escapeHtml(card.cardId)}">
            <div class="sfs-card-content">
                <div class="sfs-card-field">
                    <span class="sfs-card-field-label">Term</span>
                    <div class="sfs-card-front">${escapeHtml(card.front)}</div>
                </div>
                <div class="sfs-card-field">
                    <span class="sfs-card-field-label">Definition</span>
                    <div class="sfs-card-back">${escapeHtml(card.back)}</div>
                </div>
            </div>
            <div class="sfs-card-status">
                ${cardStatusBadge(card)}
                ${reportBadge(card)}
                ${card.flag ? `<div class="sfs-flag-detail">Flagged for "${escapeHtml(getReasonLabel(card.flag.reason))}"${card.flag.note ? `: ${escapeHtml(card.flag.note)}` : ''}</div>` : ''}
            </div>
            <div class="sfs-card-actions">${actions}</div>
        </div>
    `;
}

function openFlagModal(cardId, mode) {
    flagModalCardId = cardId;
    flagModalMode = mode;
    document.getElementById('sfs-flag-modal-title').textContent = mode === 'reflag' ? 'Re-flag this card' : 'Flag this card';
    document.getElementById('sfs-flag-reason').value = 'incorrect';
    document.getElementById('sfs-flag-note').value = '';
    document.getElementById('sfs-flag-modal').classList.add('show');
}

function closeFlagModal() {
    document.getElementById('sfs-flag-modal').classList.remove('show');
    flagModalCardId = null;
}

async function submitFlag() {
    const reason = document.getElementById('sfs-flag-reason').value;
    const note = document.getElementById('sfs-flag-note').value;
    const endpoint = flagModalMode === 'reflag' ? 'reflag' : 'flag';

    try {
        const courseId = await getCurrentCourseId();
        const response = await fetch(`/api/student-flashcard-sets/instructor/${encodeURIComponent(currentDetailSetId)}/cards/${encodeURIComponent(flagModalCardId)}/${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ courseId, reason, note })
        });
        const result = await response.json();
        if (!result.success) throw new Error(result.message || 'Failed to flag card');

        showNotification(result.message, 'success');
        closeFlagModal();
        await loadSetDetail();
        syncPracticeCardsAfterDetailReload();
    } catch (error) {
        console.error('Error flagging card:', error);
        showNotification(error.message || 'Unable to flag card', 'error');
    }
}

/** Keeps the practice carousel's card data in sync after a flag/approve
 * action reloads the detail view's data out from under it. */
function syncPracticeCardsAfterDetailReload() {
    if (document.getElementById('sfs-practice-view').style.display === 'none') return;
    practiceCards = currentDetailCards.slice();
    practiceOriginalOrder = practiceCards.slice();
    practiceShuffleEnabled = false;
    document.getElementById('sfs-practice-shuffle').setAttribute('aria-pressed', 'false');
    renderPracticeCard();
}

async function approveCard(cardId) {
    try {
        const courseId = await getCurrentCourseId();
        const response = await fetch(`/api/student-flashcard-sets/instructor/${encodeURIComponent(currentDetailSetId)}/cards/${encodeURIComponent(cardId)}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ courseId })
        });
        const result = await response.json();
        if (!result.success) throw new Error(result.message || 'Failed to approve card');

        showNotification(result.message, 'success');
        await loadSetDetail();
        syncPracticeCardsAfterDetailReload();
    } catch (error) {
        console.error('Error approving card:', error);
        showNotification(error.message || 'Unable to approve card', 'error');
    }
}

// ---------- Practice view: flip through every card, same carousel the
// student side uses, so instructors can review a set the way students do. ----------

function startPractice() {
    // A copy, not the same reference as currentDetailCards - shuffling
    // practice order must not silently reorder the detail view's card list
    // underneath it.
    practiceCards = currentDetailCards.slice();
    practiceOriginalOrder = practiceCards.slice();
    practiceShuffleEnabled = false;
    practiceIndex = 0;
    practiceFlipped = false;
    practiceHasFlippedOnce = false;
    document.getElementById('sfs-detail-view').style.display = 'none';
    document.getElementById('sfs-practice-view').style.display = 'block';
    document.getElementById('sfs-practice-view').classList.remove('sfs-practice-fullscreen');
    document.getElementById('sfs-practice-title').textContent = currentDetailTitle;
    renderPracticeCard();
}

function showDetailFromPractice() {
    document.getElementById('sfs-practice-view').style.display = 'none';
    document.getElementById('sfs-detail-view').style.display = 'block';
}

function renderPracticeCard() {
    const card = practiceCards[practiceIndex];
    const frontContent = document.getElementById('sfs-practice-content-front');
    const backContent = document.getElementById('sfs-practice-content-back');
    const flipCardEl = document.getElementById('sfs-practice-flip-card');
    const flagBtn = document.getElementById('sfs-practice-flag-btn');

    frontContent.textContent = card ? card.front : 'No cards in this set.';
    backContent.textContent = card ? card.back : '';
    flipCardEl.classList.toggle('is-flipped', practiceFlipped);
    flipCardEl.setAttribute('aria-pressed', String(practiceFlipped));

    flagBtn.style.display = card ? '' : 'none';
    flagBtn.dataset.cardId = card ? card.cardId : '';
    flagBtn.dataset.mode = card && card.flag && card.flag.status === 'resubmitted' ? 'reflag' : 'flag';

    document.getElementById('sfs-practice-prev').disabled = practiceIndex <= 0;
    document.getElementById('sfs-practice-next').disabled = practiceIndex >= practiceCards.length - 1;
    document.getElementById('sfs-practice-progress').textContent = practiceCards.length
        ? `${practiceIndex + 1}/${practiceCards.length}`
        : '';

    const hint = flipCardEl.querySelector('.sfs-flip-hint');
    if (hint) hint.style.display = practiceHasFlippedOnce ? 'none' : '';

    // Read-aloud only ever reads the term, so it has nothing to do once the
    // card is flipped to its definition side.
    document.getElementById('sfs-practice-speak-btn').style.display = practiceFlipped ? 'none' : '';
}

function openFlagModalFromPractice() {
    const flagBtn = document.getElementById('sfs-practice-flag-btn');
    if (!flagBtn.dataset.cardId) return;
    openFlagModal(flagBtn.dataset.cardId, flagBtn.dataset.mode);
}

function flipPracticeCard() {
    if (!practiceCards[practiceIndex]) return;
    practiceFlipped = !practiceFlipped;
    practiceHasFlippedOnce = true;
    renderPracticeCard();
}

/** Term-only (the button itself is hidden once flipped to the definition
 * side). Browser-native, no server round-trip. */
function speakCurrentPracticeCard() {
    const card = practiceCards[practiceIndex];
    if (!card) return;
    if (!('speechSynthesis' in window)) {
        showNotification('Reading cards aloud is not supported in this browser', 'error');
        return;
    }
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(card.front));
}

/** Fisher-Yates - reorders in place and jumps back to the first card. */
/** A toggle, not a one-shot reorder: turning it on shuffles (Fisher-Yates)
 * and remembers that state; turning it off restores the order the set
 * actually loaded in. Either way jumps back to the first card so "where
 * am I" stays unambiguous across the reorder. */
function toggleShuffle() {
    practiceShuffleEnabled = !practiceShuffleEnabled;
    if (practiceShuffleEnabled) {
        for (let i = practiceCards.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [practiceCards[i], practiceCards[j]] = [practiceCards[j], practiceCards[i]];
        }
    } else {
        practiceCards = practiceOriginalOrder.slice();
    }
    practiceIndex = 0;
    practiceFlipped = false;
    practiceHasFlippedOnce = false;
    renderPracticeCard();
    document.getElementById('sfs-practice-shuffle').setAttribute('aria-pressed', String(practiceShuffleEnabled));
    showShuffleToast(practiceShuffleEnabled ? 'Card shuffle is ON' : 'Card shuffle is OFF');
}

function showShuffleToast(message) {
    const toast = document.getElementById('sfs-practice-shuffle-toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = window.setTimeout(() => toast.classList.remove('show'), 5000);
}

function restartPractice() {
    practiceIndex = 0;
    practiceFlipped = false;
    practiceHasFlippedOnce = false;
    renderPracticeCard();
}

function toggleSettingsMenu() {
    const menu = document.getElementById('sfs-practice-settings-menu');
    const isOpen = menu.style.display !== 'none';
    if (isOpen) {
        closeSettingsMenu();
    } else {
        menu.style.display = '';
        document.getElementById('sfs-practice-settings').setAttribute('aria-expanded', 'true');
        document.getElementById('sfs-practice-restart').focus();
    }
}

function closeSettingsMenu() {
    document.getElementById('sfs-practice-settings-menu').style.display = 'none';
    document.getElementById('sfs-practice-settings').setAttribute('aria-expanded', 'false');
}

function openRestartConfirmModal() {
    document.getElementById('sfs-practice-restart-confirm-modal').classList.add('show');
}

function closeRestartConfirmModal() {
    document.getElementById('sfs-practice-restart-confirm-modal').classList.remove('show');
}

/** Slides/tilts the current card away like it's being tucked behind the
 * deck, swaps the content, then pops the new card back in. */
function movePractice(index, direction) {
    if (index < 0 || index >= practiceCards.length) return;
    const flipCardEl = document.getElementById('sfs-practice-flip-card');
    const exitClass = direction === 'prev' ? 'sfs-card-exit-prev' : 'sfs-card-exit-next';

    flipCardEl.classList.add(exitClass);
    window.setTimeout(() => {
        practiceIndex = index;
        practiceFlipped = false;
        renderPracticeCard();

        flipCardEl.classList.remove(exitClass);
        flipCardEl.classList.add('sfs-card-enter');
        requestAnimationFrame(() => {
            requestAnimationFrame(() => flipCardEl.classList.remove('sfs-card-enter'));
        });
    }, 220);
}

document.addEventListener('DOMContentLoaded', () => {
    loadCourseName();
    loadSetList();

    document.getElementById('sfs-refresh').addEventListener('click', loadSetList);
    document.getElementById('sfs-back-to-list').addEventListener('click', () => {
        document.getElementById('sfs-detail-view').style.display = 'none';
        document.getElementById('sfs-list-view').style.display = 'block';
        loadSetList();
    });
    document.getElementById('sfs-flag-submit').addEventListener('click', submitFlag);
    document.getElementById('sfs-flag-cancel').addEventListener('click', closeFlagModal);
    document.getElementById('sfs-flag-modal-close').addEventListener('click', closeFlagModal);

    document.getElementById('sfs-practice-btn').addEventListener('click', startPractice);
    document.getElementById('sfs-practice-back').addEventListener('click', showDetailFromPractice);
    document.getElementById('sfs-practice-flip-card').addEventListener('click', flipPracticeCard);
    document.getElementById('sfs-practice-prev').addEventListener('click', (event) => {
        movePractice(practiceIndex - 1, 'prev');
        event.currentTarget.blur();
    });
    document.getElementById('sfs-practice-next').addEventListener('click', (event) => {
        movePractice(practiceIndex + 1, 'next');
        event.currentTarget.blur();
    });
    // Blurring after each click matters here: without it, focus stays on
    // the button, and a later Space press (meant to flip the card) gets
    // intercepted by the browser's native "activate the focused button"
    // behavior instead - e.g. re-toggling fullscreen right back off.
    document.getElementById('sfs-practice-expand').addEventListener('click', (event) => {
        document.getElementById('sfs-practice-view').classList.toggle('sfs-practice-fullscreen');
        event.currentTarget.blur();
    });
    document.getElementById('sfs-practice-shuffle').addEventListener('click', (event) => {
        toggleShuffle();
        event.currentTarget.blur();
    });
    document.getElementById('sfs-practice-fullscreen-close').addEventListener('click', (event) => {
        document.getElementById('sfs-practice-view').classList.remove('sfs-practice-fullscreen');
        event.currentTarget.blur();
    });

    document.getElementById('sfs-practice-settings').addEventListener('click', (event) => {
        event.stopPropagation();
        toggleSettingsMenu();
    });
    document.getElementById('sfs-practice-restart').addEventListener('click', () => {
        closeSettingsMenu();
        openRestartConfirmModal();
    });
    document.addEventListener('click', (event) => {
        const wrap = document.getElementById('sfs-practice-settings')?.closest('.sfs-settings-wrap');
        if (wrap && !wrap.contains(event.target)) closeSettingsMenu();
    });
    document.getElementById('sfs-practice-restart-confirm-close').addEventListener('click', closeRestartConfirmModal);
    document.getElementById('sfs-practice-restart-confirm-cancel').addEventListener('click', closeRestartConfirmModal);
    document.getElementById('sfs-practice-restart-confirm-submit').addEventListener('click', () => {
        closeRestartConfirmModal();
        restartPractice();
    });

    // Blurred after use like the nav/expand/shuffle/restart buttons - these
    // are role="button" spans, which the app-wide focus ring rule
    // ([role="button"]:focus-visible) also covers, so a click here would
    // otherwise leave a blue ring stuck on the icon through every
    // subsequent arrow-key card change (nothing else moves focus away).
    const speakBtn = document.getElementById('sfs-practice-speak-btn');
    speakBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        speakCurrentPracticeCard();
        event.currentTarget.blur();
    });
    speakBtn.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            speakCurrentPracticeCard();
        }
    });

    const practiceFlagBtn = document.getElementById('sfs-practice-flag-btn');
    practiceFlagBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        openFlagModalFromPractice();
        event.currentTarget.blur();
    });
    practiceFlagBtn.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            openFlagModalFromPractice();
        }
    });

    document.addEventListener('keydown', (event) => {
        if (document.getElementById('sfs-practice-view').style.display === 'none') return;
        if (document.getElementById('sfs-flag-modal').classList.contains('show')) return;
        if (document.getElementById('sfs-practice-restart-confirm-modal').classList.contains('show')) return;
        if (event.key === 'Escape') {
            closeSettingsMenu();
            document.getElementById('sfs-practice-view').classList.remove('sfs-practice-fullscreen');
            return;
        }
        if (event.target.closest('input, textarea, select')) return;
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            movePractice(practiceIndex - 1, 'prev');
            return;
        }
        if (event.key === 'ArrowRight') {
            event.preventDefault();
            movePractice(practiceIndex + 1, 'next');
            return;
        }
        if (event.target.closest('button, a') && event.target.id !== 'sfs-practice-flip-card') return;
        if (event.key === ' ' || event.key === 'Enter') {
            event.preventDefault();
            flipPracticeCard();
        }
    });
});
