/**
 * Class Sets tab (#696): browse and study flashcard sets other students in
 * the course have shared. Lazy-initialized by flashcards.js the first time
 * this tab is opened.
 *
 * Study UI is a single-card flip carousel (matches the Instructor Decks
 * study screen) rather than a flat list - cards are reported via a small
 * flag icon that only appears while hovering/focusing the card, not a
 * persistent per-row button.
 */
(function () {
    let initialized = false;
    let currentSetId = null;
    let allCards = []; // the full set, fetched once per study session (#785)
    let currentCards = []; // the current working list - all cards, or just "still learning" during a relearn round
    let originalCardOrder = [];
    let shuffleEnabled = false;
    let currentIndex = 0;
    let flipped = false;
    let hasFlippedOnce = false;
    let reportCardId = null;
    let cardMastery = {}; // cardId -> 'known' | 'learning', seeded from the server and updated as the student marks cards (#785)
    let markingCard = false; // guards against double-firing while a mark request is in flight
    let practiceModeEnabled = false; // Practice-mode toggle next to Shuffle - off by default, ArrowLeft/Right are plain navigation until it's on (#785)
    let favoriteCardIds = new Set(); // cards this student has starred in the open set (#784)
    let starredOnly = false; // "Starred cards only" settings item (#784)
    let savingFavorite = false;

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

    /** More than 3 units reads better as a count than a wall of names. */
    function formatUnitNames(names) {
        if (!names || names.length === 0) return '';
        if (names.length > 3) return `${names.length} units selected`;
        return names.join(', ');
    }

    async function init() {
        if (initialized) return;
        initialized = true;

        document.getElementById('class-set-back').addEventListener('click', showList);
        document.getElementById('class-set-flip-card').addEventListener('click', flipCard);
        // With Practice on, these two become the red X / green check mark
        // buttons (#785); otherwise they're plain Prev/Next.
        document.getElementById('class-set-prev').addEventListener('click', (event) => {
            if (practiceModeEnabled) markCurrentCard('learning');
            else moveTo(currentIndex - 1, 'prev');
            event.currentTarget.blur();
        });
        document.getElementById('class-set-next').addEventListener('click', (event) => {
            if (practiceModeEnabled) markCurrentCard('known');
            else moveTo(currentIndex + 1, 'next');
            event.currentTarget.blur();
        });
        // Practice-only "go back one card" - plain navigation, no unmarking.
        document.getElementById('class-set-back-card').addEventListener('click', (event) => {
            if (!markingCard) moveTo(currentIndex - 1, 'prev');
            event.currentTarget.blur();
        });
        // Blurring after each click matters here: without it, focus stays on
        // the button, and a later Space press (meant to flip the card) gets
        // intercepted by the browser's native "activate the focused button"
        // behavior instead - e.g. re-toggling fullscreen right back off.
        document.getElementById('class-set-expand').addEventListener('click', (event) => {
            document.getElementById('class-set-study').classList.toggle('sfs-practice-fullscreen');
            event.currentTarget.blur();
        });
        document.getElementById('class-set-shuffle').addEventListener('click', (event) => {
            toggleShuffle();
            event.currentTarget.blur();
        });
        document.getElementById('class-set-practice-mode-toggle').addEventListener('change', (event) => {
            togglePracticeMode(event.currentTarget.checked);
        });
        document.getElementById('class-set-fullscreen-close').addEventListener('click', (event) => {
            document.getElementById('class-set-study').classList.remove('sfs-practice-fullscreen');
            event.currentTarget.blur();
        });

        document.getElementById('class-set-settings').addEventListener('click', (event) => {
            event.stopPropagation();
            toggleSettingsMenu();
        });
        document.getElementById('class-set-restart').addEventListener('click', () => {
            closeSettingsMenu();
            openRestartConfirmModal();
        });
        document.getElementById('class-set-starred-only').addEventListener('click', () => {
            closeSettingsMenu();
            toggleStarredOnly();
        });
        document.getElementById('class-set-view-progress').addEventListener('click', (event) => {
            event.stopPropagation();
            toggleProgressMenu();
        });
        document.addEventListener('click', (event) => {
            const wrap = document.getElementById('class-set-settings')?.closest('.sfs-settings-wrap');
            if (wrap && !wrap.contains(event.target)) closeSettingsMenu();
            const progressWrap = document.getElementById('class-set-view-progress')?.closest('.sfs-settings-wrap');
            if (progressWrap && !progressWrap.contains(event.target)) closeProgressMenu();
        });
        document.getElementById('class-set-restart-confirm-close').addEventListener('click', closeRestartConfirmModal);
        document.getElementById('class-set-restart-confirm-cancel').addEventListener('click', closeRestartConfirmModal);
        document.getElementById('class-set-restart-confirm-submit').addEventListener('click', () => {
            closeRestartConfirmModal();
            restartStudy();
        });

        document.getElementById('class-set-complete-relearn').addEventListener('click', practiceStillLearningOnly);
        document.getElementById('class-set-complete-restart').addEventListener('click', restartWholeSetFromComplete);
        document.getElementById('class-set-complete-back').addEventListener('click', () => {
            document.getElementById('class-set-complete').style.display = 'none';
            showList();
        });

        // Blurred after use like the nav/expand/shuffle/restart buttons -
        // these are role="button" spans, which the app-wide focus ring rule
        // ([role="button"]:focus-visible) also covers, so a click here would
        // otherwise leave a blue ring stuck on the icon through every
        // subsequent arrow-key card change (nothing else moves focus away).
        const speakBtn = document.getElementById('class-set-speak-btn');
        speakBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            speakCurrentCard();
            event.currentTarget.blur();
        });
        speakBtn.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                speakCurrentCard();
            }
        });

        // Unlike read-aloud, focus is kept here after a click/keypress:
        // aria-pressed changes, and a keyboard user should hear that.
        const starBtn = document.getElementById('class-set-star-btn');
        starBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            toggleFavorite();
        });
        starBtn.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                toggleFavorite();
            }
        });

        document.addEventListener('keydown', (event) => {
            if (document.getElementById('class-set-study').style.display === 'none') return;
            if (document.getElementById('report-card-modal').classList.contains('show')) return;
            if (document.getElementById('class-set-restart-confirm-modal').classList.contains('show')) return;
            if (event.key === 'Escape') {
                closeSettingsMenu();
                closeProgressMenu();
                document.getElementById('class-set-study').classList.remove('sfs-practice-fullscreen');
                return;
            }
            // A checkbox (e.g. the Practice toggle the student just clicked)
            // has no arrow-key behavior of its own, so it mustn't swallow the
            // practice arrows - but Space/Enter must still toggle it, and
            // text fields and selects keep every key.
            if (event.target.closest('textarea, select, input:not([type="checkbox"])')) return;
            if (event.target.closest('input[type="checkbox"]') && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            // Only repurposed from plain navigation while Practice mode is on
            // (#785): Left marks "Still learning", Right marks "Know it",
            // each marking and advancing in one motion. With the toggle off,
            // or with the Prev/Next *buttons* either way, it's just navigation.
            if (event.key === 'ArrowLeft') {
                event.preventDefault();
                if (practiceModeEnabled) {
                    markCurrentCard('learning');
                } else {
                    moveTo(currentIndex - 1, 'prev');
                }
                return;
            }
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                if (practiceModeEnabled) {
                    markCurrentCard('known');
                } else {
                    moveTo(currentIndex + 1, 'next');
                }
                return;
            }
            if (event.target.closest('button, a') && event.target.id !== 'class-set-flip-card') return;
            if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                flipCard();
            }
        });

        const reportBtn = document.getElementById('class-set-report-btn');
        reportBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            openReportModal();
            event.currentTarget.blur();
        });
        reportBtn.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                openReportModal();
            }
        });

        document.getElementById('report-card-modal-close').addEventListener('click', closeReportModal);
        document.getElementById('report-card-submit').addEventListener('click', submitReport);
        document.querySelectorAll('input[name="report-card-reason"]').forEach((input) => {
            input.addEventListener('change', updateReportSubmitState);
        });

        await loadList();
    }

    function updateReportSubmitState() {
        const selected = document.querySelector('input[name="report-card-reason"]:checked');
        document.getElementById('report-card-submit').disabled = !selected;
    }

    async function loadList() {
        const loading = document.getElementById('class-sets-loading');
        const empty = document.getElementById('class-sets-empty');
        const list = document.getElementById('class-sets-list');
        loading.style.display = '';
        empty.style.display = 'none';
        list.innerHTML = '';

        try {
            const courseId = getCurrentCourseId();
            if (!courseId) throw new Error('No course is selected.');

            const response = await fetch(`/api/student-flashcard-sets/student?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to load class sets');

            const sets = (result.data || []).filter(set => !set.isOwn);
            if (sets.length === 0) {
                empty.style.display = '';
                return;
            }
            list.innerHTML = sets.map(renderSetSummary).join('');
        } catch (error) {
            console.error('Error loading class sets:', error);
            showNotification(error.message || 'Unable to load class sets', 'error');
        } finally {
            loading.style.display = 'none';
        }
    }

    function renderSetSummary(set) {
        return `
            <div class="sfs-set-card sfs-set-card-with-action" data-set-id="${escapeHtml(set.setId)}">
                <div class="sfs-set-card-main">
                    <div class="sfs-set-card-title">${escapeHtml(set.title)}</div>
                    <div class="sfs-set-card-meta">
                        <span>By ${escapeHtml(set.authorName)}</span>
                        <span>${escapeHtml(formatUnitNames(set.unitNames))}</span>
                        <span>${set.cardCount} card${set.cardCount === 1 ? '' : 's'}</span>
                    </div>
                </div>
                <button type="button" class="primary-button sfs-set-card-practice-btn" data-set-id="${escapeHtml(set.setId)}">
                    <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14" aria-hidden="true"><polygon points="6 4 20 12 6 20"></polygon></svg>
                    Practice
                </button>
            </div>
        `;
    }

    document.addEventListener('click', (event) => {
        const practiceBtn = event.target.closest('#class-sets-list .sfs-set-card-practice-btn');
        if (practiceBtn) {
            event.stopPropagation();
            openSet(practiceBtn.dataset.setId);
            return;
        }
        const card = event.target.closest('#class-sets-list .sfs-set-card');
        if (card) openSet(card.dataset.setId);
    });

    async function openSet(setId) {
        currentSetId = setId;
        document.getElementById('class-sets-list').style.display = 'none';
        document.getElementById('class-sets-empty').style.display = 'none';
        document.getElementById('class-set-study').style.display = '';

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(setId)}?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to load set');

            const set = result.data;
            document.getElementById('class-set-title').textContent = set.title;
            document.getElementById('class-set-meta').textContent = `By ${set.authorName} - ${formatUnitNames(set.unitNames)}`;
            document.getElementById('class-set-study').classList.remove('sfs-practice-fullscreen');
            document.getElementById('class-set-complete').style.display = 'none';
            allCards = set.cards || [];
            currentCards = allCards.slice();
            originalCardOrder = currentCards.slice();
            shuffleEnabled = false;
            currentIndex = 0;
            flipped = false;
            hasFlippedOnce = false;
            cardMastery = {};
            practiceModeEnabled = false;
            document.getElementById('class-set-practice-mode-toggle').checked = false;
            applyPracticeModeUI();
            document.getElementById('class-set-flash').classList.remove('show');
            favoriteCardIds = new Set();
            starredOnly = false;
            updateStarredOnlyMenuItem();
            renderCurrentCard();
            loadMastery();
            loadFavorites();
        } catch (error) {
            console.error('Error opening class set:', error);
            showNotification(error.message || 'Unable to open this set', 'error');
            showList();
        }
    }

    /** Prior mastery, carried across sessions/devices (#785) - loaded after
     * the first card is already showing, so a slow request never delays
     * entering study; it only affects the completion-screen tally for cards
     * the student doesn't re-mark this session. */
    async function loadMastery() {
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(currentSetId)}/mastery?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (result.success) cardMastery = result.data || {};
        } catch (error) {
            console.error('Error loading flashcard mastery:', error);
        }
    }

    /**
     * Mark the current card and advance in one motion (#785) - repurposes
     * what used to be plain ArrowLeft/ArrowRight navigation, and backs the
     * X / check buttons. Locked from the request until the card has
     * finished sliding away, so a fast double-press can't mark one card
     * twice.
     */
    async function markCurrentCard(rating) {
        const card = currentCards[currentIndex];
        if (!card || !card.cardId || markingCard) return;

        markingCard = true;
        updateNavButtons();
        let unlockLater = false;
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(currentSetId)}/cards/${encodeURIComponent(card.cardId)}/mastery`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, rating })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to save progress');

            cardMastery[card.cardId] = rating;
            showMasteryFlash(rating);
            unlockLater = true;
            // "Know it" sends the card off to the right, "Still learning" to
            // the left - the same sides as the check / X buttons. The 'prev'
            // exit animation is the rightward one, 'next' the leftward one.
            const exitDirection = rating === 'known' ? 'prev' : 'next';
            const unlock = () => {
                markingCard = false;
                updateNavButtons();
            };
            if (currentIndex >= currentCards.length - 1) {
                // The last card slides to the back like every other one
                // before the completion screen replaces it, with a short
                // pause so the flash over it can still be read.
                slideCardAway(exitDirection, () => {
                    window.setTimeout(() => {
                        document.getElementById('class-set-flip-card').classList.remove('sfs-card-exit-next', 'sfs-card-exit-prev');
                        showStudyComplete();
                        unlock();
                    }, 180);
                });
            } else {
                moveTo(currentIndex + 1, exitDirection, unlock);
            }
        } catch (error) {
            console.error('Error saving flashcard mastery:', error);
            showNotification(error.message || 'Unable to save progress', 'error');
        } finally {
            if (!unlockLater) {
                markingCard = false;
                updateNavButtons();
            }
        }
    }

    /** A card the student never got to this session keeps no entry here,
     * which counts as "still learning" below - an unconfirmed card is never
     * silently treated as known. */
    function showStudyComplete() {
        const knownCount = currentCards.filter(card => cardMastery[card.cardId] === 'known').length;
        const learningCount = currentCards.length - knownCount;

        document.getElementById('class-set-study').style.display = 'none';
        document.getElementById('class-set-study').classList.remove('sfs-practice-fullscreen');
        document.getElementById('class-set-complete').style.display = '';
        document.getElementById('class-set-complete-known-count').textContent = String(knownCount);
        document.getElementById('class-set-complete-learning-count').textContent = String(learningCount);

        const relearnBtn = document.getElementById('class-set-complete-relearn');
        relearnBtn.closest('.sfs-complete-action').style.display = learningCount === 0 ? 'none' : '';
    }

    /** Narrows the working deck to only the cards NOT marked "known" and
     * loops back through the same study flow - the "repractice just the
     * ones you haven't learned yet" the issue asks for. */
    function practiceStillLearningOnly() {
        const stillLearning = currentCards.filter(card => cardMastery[card.cardId] !== 'known');
        if (!stillLearning.length) return;

        currentCards = stillLearning;
        originalCardOrder = currentCards.slice();
        shuffleEnabled = false;
        currentIndex = 0;
        flipped = false;
        hasFlippedOnce = false;
        document.getElementById('class-set-complete').style.display = 'none';
        document.getElementById('class-set-study').style.display = '';
        renderCurrentCard();
    }

    /** Back to every card in the set, not just whatever subset a relearn
     * round narrowed down to - existing marks are kept, only the position
     * resets, same as the mid-session "Restart flashcards" settings item. */
    function restartWholeSetFromComplete() {
        currentCards = baseDeck();
        originalCardOrder = currentCards.slice();
        shuffleEnabled = false;
        currentIndex = 0;
        flipped = false;
        hasFlippedOnce = false;
        document.getElementById('class-set-complete').style.display = 'none';
        document.getElementById('class-set-study').style.display = '';
        renderCurrentCard();
    }

    function renderCurrentCard() {
        const card = currentCards[currentIndex];
        const frontContent = document.getElementById('class-set-card-content-front');
        const backContent = document.getElementById('class-set-card-content-back');
        const flipCardEl = document.getElementById('class-set-flip-card');

        frontContent.textContent = card ? card.front : 'This set has no visible cards.';
        backContent.textContent = card ? card.back : '';
        flipCardEl.classList.toggle('is-flipped', flipped);
        flipCardEl.setAttribute('aria-pressed', String(flipped));

        updateNavButtons();
        document.getElementById('class-set-progress').textContent = currentCards.length
            ? `${currentIndex + 1}/${currentCards.length}`
            : '';

        const hint = flipCardEl.querySelector('.sfs-flip-hint');
        if (hint) hint.style.display = hasFlippedOnce ? 'none' : '';

        // Read-aloud only ever reads the term, so it has nothing to do once
        // the card is flipped to its definition side.
        document.getElementById('class-set-speak-btn').style.display = flipped ? 'none' : '';
        renderStarButton(card);
    }

    // ---------- Starred cards (#784) ----------

    /** Loaded after the first card is showing, like loadMastery, so a slow
     * request never delays entering study. */
    async function loadFavorites() {
        const setId = currentSetId;
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(setId)}/favorites?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (result.success && setId === currentSetId) {
                favoriteCardIds = new Set((result.data && result.data.cardIds) || []);
                renderStarButton(currentCards[currentIndex]);
            }
        } catch (error) {
            console.error('Error loading starred flashcards:', error);
        }
    }

    function renderStarButton(card) {
        const starBtn = document.getElementById('class-set-star-btn');
        if (!card || !card.cardId) {
            starBtn.style.display = 'none';
            return;
        }
        const starred = favoriteCardIds.has(card.cardId);
        starBtn.style.display = '';
        starBtn.classList.toggle('is-starred', starred);
        starBtn.setAttribute('aria-pressed', String(starred));
        starBtn.title = starred ? 'Unstar this card' : 'Star this card';
    }

    async function toggleFavorite() {
        const card = currentCards[currentIndex];
        if (!card || !card.cardId || savingFavorite) return;

        const favorited = !favoriteCardIds.has(card.cardId);
        savingFavorite = true;
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(currentSetId)}/cards/${encodeURIComponent(card.cardId)}/favorite`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, favorited })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to save star');

            if (favorited) favoriteCardIds.add(card.cardId);
            else favoriteCardIds.delete(card.cardId);
            renderStarButton(currentCards[currentIndex]);
        } catch (error) {
            console.error('Error saving starred flashcard:', error);
            showNotification(error.message || 'Unable to save star', 'error');
        } finally {
            savingFavorite = false;
        }
    }

    /** Every card, or only the starred ones while "Starred cards only" is on. */
    function baseDeck() {
        return starredOnly ? allCards.filter(card => favoriteCardIds.has(card.cardId)) : allCards.slice();
    }

    function updateStarredOnlyMenuItem() {
        document.getElementById('class-set-starred-only').setAttribute('aria-checked', String(starredOnly));
    }

    /** Narrows study to the starred cards (or back to the whole set). A card
     * unstarred mid-round stays in that round; it drops out next time the
     * deck is rebuilt (restart, or toggling this again). */
    function toggleStarredOnly() {
        if (!starredOnly && !allCards.some(card => favoriteCardIds.has(card.cardId))) {
            showNotification('Star a card first to study only your starred cards.', 'info');
            return;
        }
        starredOnly = !starredOnly;
        updateStarredOnlyMenuItem();
        currentCards = baseDeck();
        originalCardOrder = currentCards.slice();
        shuffleEnabled = false;
        document.getElementById('class-set-shuffle').setAttribute('aria-pressed', 'false');
        currentIndex = 0;
        flipped = false;
        hasFlippedOnce = false;
        document.getElementById('class-set-complete').style.display = 'none';
        document.getElementById('class-set-study').style.display = '';
        renderCurrentCard();
        showShuffleToast(starredOnly ? 'Starred cards only' : 'All cards');
    }

    function flipCard() {
        if (!currentCards[currentIndex]) return;
        flipped = !flipped;
        hasFlippedOnce = true;
        renderCurrentCard();
    }

    /** Reads whichever face is currently showing - the term if the card is
     * still unflipped, the definition once it's flipped. Browser-native, no
     * server round-trip. */
    /** Term-only (the button itself is hidden once flipped to the
     * definition side). */
    function speakCurrentCard() {
        const card = currentCards[currentIndex];
        if (!card) return;
        if (!('speechSynthesis' in window)) {
            showNotification('Reading cards aloud is not supported in this browser', 'error');
            return;
        }
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(card.front));
    }

    /** A toggle, not a one-shot reorder: turning it on shuffles (Fisher-
     * Yates) and remembers that state; turning it off restores the order
     * the set actually loaded in. Either way jumps back to the first card
     * so "where am I" stays unambiguous across the reorder. */
    function toggleShuffle() {
        shuffleEnabled = !shuffleEnabled;
        if (shuffleEnabled) {
            for (let i = currentCards.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [currentCards[i], currentCards[j]] = [currentCards[j], currentCards[i]];
            }
        } else {
            currentCards = originalCardOrder.slice();
        }
        currentIndex = 0;
        flipped = false;
        hasFlippedOnce = false;
        renderCurrentCard();
        document.getElementById('class-set-shuffle').setAttribute('aria-pressed', String(shuffleEnabled));
        showShuffleToast(shuffleEnabled ? 'Card shuffle is ON' : 'Card shuffle is OFF');
    }

    function showShuffleToast(message) {
        const toast = document.getElementById('class-set-shuffle-toast');
        toast.textContent = message;
        toast.classList.add('show');
        clearTimeout(toast._hideTimer);
        toast._hideTimer = window.setTimeout(() => toast.classList.remove('show'), 5000);
    }

    /** Practice mode is off by default (#785) - flipping through cards stays
     * plain browsing until the student explicitly opts into marking. Turning
     * it off mid-session only hides the controls; marks already made are
     * kept, not discarded. */
    function togglePracticeMode(enabled) {
        practiceModeEnabled = enabled;
        applyPracticeModeUI();
        if (!enabled) closeProgressMenu();
        showShuffleToast(enabled ? 'Practice mode is ON' : 'Practice mode is OFF');
    }

    /** Practice mode changes what's shown, never where (#785): Prev/Next
     * swap their arrows for the red X / green check in place, and the
     * practice-only back + progress buttons appear at the start of the
     * right-aligned icon group, so nothing else in the row moves. */
    function applyPracticeModeUI() {
        document.getElementById('class-set-study').classList.toggle('sfs-practice-on', practiceModeEnabled);
        document.getElementById('class-set-back-card').style.display = practiceModeEnabled ? '' : 'none';
        document.getElementById('class-set-progress-wrap').style.display = practiceModeEnabled ? '' : 'none';
        updateNavButtons();
    }

    function updateNavButtons() {
        const prev = document.getElementById('class-set-prev');
        const next = document.getElementById('class-set-next');
        const back = document.getElementById('class-set-back-card');
        if (practiceModeEnabled) {
            const noCard = !currentCards[currentIndex];
            prev.disabled = noCard || markingCard;
            next.disabled = noCard || markingCard;
            prev.setAttribute('aria-label', 'Mark as still learning');
            next.setAttribute('aria-label', 'Mark as known');
            prev.title = 'Still learning';
            next.title = 'Know it';
        } else {
            prev.disabled = currentIndex <= 0;
            next.disabled = currentIndex >= currentCards.length - 1;
            prev.setAttribute('aria-label', 'Previous card');
            next.setAttribute('aria-label', 'Next card');
            prev.removeAttribute('title');
            next.removeAttribute('title');
        }
        back.disabled = currentIndex <= 0 || markingCard;
    }

    /** Big, brief confirmation of the mark just made (#785) - distinct from
     * the small persistent status badge, which is about "what is this card
     * marked as" any time you look at it, not the instant you mark it. */
    function showMasteryFlash(rating) {
        const flash = document.getElementById('class-set-flash');
        flash.textContent = rating === 'known' ? 'Know' : 'Still learning';
        flash.className = `sfs-mastery-flash show ${rating === 'known' ? 'known' : 'learning'}`;
        clearTimeout(flash._hideTimer);
        flash._hideTimer = window.setTimeout(() => flash.classList.remove('show'), 350);
    }

    function restartStudy() {
        currentIndex = 0;
        flipped = false;
        hasFlippedOnce = false;
        renderCurrentCard();
    }

    function toggleSettingsMenu() {
        const menu = document.getElementById('class-set-settings-menu');
        const isOpen = menu.style.display !== 'none';
        if (isOpen) {
            closeSettingsMenu();
        } else {
            menu.style.display = '';
            document.getElementById('class-set-settings').setAttribute('aria-expanded', 'true');
            document.getElementById('class-set-restart').focus();
        }
    }

    function closeSettingsMenu() {
        document.getElementById('class-set-settings-menu').style.display = 'none';
        document.getElementById('class-set-settings').setAttribute('aria-expanded', 'false');
    }

    /** Mid-session tally (#785) - "cards left" counts cards with no mastery
     * entry at all yet, distinct from the completion screen's tally (where
     * that's always 0, since every card gets marked by the time it shows). */
    function updateProgressMenu() {
        const known = currentCards.filter(card => cardMastery[card.cardId] === 'known').length;
        const learning = currentCards.filter(card => cardMastery[card.cardId] === 'learning').length;
        const left = currentCards.length - known - learning;
        document.getElementById('class-set-progress-known').textContent = String(known);
        document.getElementById('class-set-progress-learning').textContent = String(learning);
        document.getElementById('class-set-progress-left').textContent = String(left);
    }

    function toggleProgressMenu() {
        const menu = document.getElementById('class-set-progress-menu');
        const isOpen = menu.style.display !== 'none';
        if (isOpen) {
            closeProgressMenu();
        } else {
            updateProgressMenu();
            menu.style.display = '';
            document.getElementById('class-set-view-progress').setAttribute('aria-expanded', 'true');
        }
    }

    function closeProgressMenu() {
        document.getElementById('class-set-progress-menu').style.display = 'none';
        document.getElementById('class-set-view-progress').setAttribute('aria-expanded', 'false');
    }

    function openRestartConfirmModal() {
        document.getElementById('class-set-restart-confirm-modal').classList.add('show');
    }

    function closeRestartConfirmModal() {
        document.getElementById('class-set-restart-confirm-modal').classList.remove('show');
    }

    /** Slides/tilts the current card away like it's being tucked behind the
     * deck, swaps the content, then pops the new card back in. */
    function moveTo(index, direction, onDone) {
        if (index < 0 || index >= currentCards.length) {
            if (onDone) onDone();
            return;
        }
        const flipCardEl = document.getElementById('class-set-flip-card');
        const exitClass = direction === 'prev' ? 'sfs-card-exit-prev' : 'sfs-card-exit-next';
        slideCardAway(direction, () => {
            currentIndex = index;
            renderCurrentCard();

            flipCardEl.classList.remove(exitClass);
            flipCardEl.classList.add('sfs-card-enter');
            requestAnimationFrame(() => {
                requestAnimationFrame(() => flipCardEl.classList.remove('sfs-card-enter'));
            });
            if (onDone) onDone();
        });
    }

    /** The "tuck it behind the deck" exit half of a card change. Leaves the
     * exit class on; the caller removes it once it's swapped content in. */
    function slideCardAway(direction, then) {
        const flipCardEl = document.getElementById('class-set-flip-card');
        const exitClass = direction === 'prev' ? 'sfs-card-exit-prev' : 'sfs-card-exit-next';

        // Snap back to the front face instantly before sliding away - without
        // this, a card left flipped when you navigate away still shows its
        // back face throughout the whole 220ms exit animation (the 3D flip
        // itself takes 950ms, so un-flipping as part of the normal render
        // cycle below is nowhere near done by the time the card is gone).
        if (flipped) {
            const innerEl = document.getElementById('class-set-flip-card-inner');
            innerEl.style.transition = 'none';
            flipped = false;
            flipCardEl.classList.remove('is-flipped');
            flipCardEl.setAttribute('aria-pressed', 'false');
            void innerEl.offsetHeight; // force the no-transition snap to apply before it's cleared
            innerEl.style.transition = '';
        }

        flipCardEl.classList.add(exitClass);
        window.setTimeout(then, 220);
    }

    function showList() {
        document.getElementById('class-set-study').style.display = 'none';
        document.getElementById('class-set-complete').style.display = 'none';
        document.getElementById('class-sets-list').style.display = '';
        currentSetId = null;
        currentCards = [];
        loadList();
    }

    function openReportModal() {
        const card = currentCards[currentIndex];
        if (!card) return;
        reportCardId = card.cardId;
        document.querySelectorAll('input[name="report-card-reason"]').forEach((input) => { input.checked = false; });
        document.getElementById('report-card-comment').value = '';
        updateReportSubmitState();
        document.getElementById('report-card-modal').classList.add('show');
    }

    function closeReportModal() {
        document.getElementById('report-card-modal').classList.remove('show');
        reportCardId = null;
    }

    async function submitReport() {
        const selected = document.querySelector('input[name="report-card-reason"]:checked');
        if (!selected) return;
        const reason = selected.value;
        const comment = document.getElementById('report-card-comment').value;

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(currentSetId)}/cards/${encodeURIComponent(reportCardId)}/report`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, reason, comment })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to send report');

            showNotification('Report sent to the card author', 'success');
            closeReportModal();
        } catch (error) {
            console.error('Error reporting card:', error);
            showNotification(error.message || 'Unable to send report', 'error');
        }
    }

    window.ClassFlashcardSets = { init, openReportModal };
})();
