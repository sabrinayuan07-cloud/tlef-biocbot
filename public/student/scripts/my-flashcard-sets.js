/**
 * My Sets tab (#696): create, edit, and manage the student's own flashcard
 * sets. Lazy-initialized by flashcards.js the first time this tab is opened.
 *
 * Two editor modes, matching the backend's per-card endpoints (there's no
 * bulk card-replace route, unlike FlashcardDeck's draft/publish flow):
 * - Creating a new set: title/units/access + a dynamic list of blank card
 *   rows, all submitted together in one POST ("Create" / "Create and
 *   practice") - nothing exists server-side yet, so there's nothing to
 *   autosave; Cancel/back confirm before discarding.
 * - Editing an existing set: every field autosaves on blur/change (title,
 *   description, units, each card's term/definition, hidden toggle, access) -
 *   there's no explicit Save button and no discard-confirm, since nothing is
 *   ever left unsaved. Card order is persisted via a reorder endpoint
 *   whenever cards are dragged.
 */
(function () {
    let initialized = false;
    let units = [];
    let editingSetId = null; // null while creating a new set
    let pendingAccess = { isPrivate: false, isAnonymous: false };
    let practiceAllCards = []; // the full set, fetched once per practice session (#785)
    let practiceCards = []; // the current working list - all cards, or just "still learning" during a relearn round
    let practiceOriginalOrder = [];
    let practiceShuffleEnabled = false;
    let practiceSetId = null;
    let practiceIndex = 0;
    let practiceFlipped = false;
    let practiceHasFlippedOnce = false;
    let practiceMastery = {}; // cardId -> 'known' | 'learning', seeded from the server and updated as the student marks cards (#785)
    let practiceMarking = false; // guards against double-firing while a mark request is in flight
    let practiceModeEnabled = false; // Practice-mode toggle next to Shuffle - off by default, ArrowLeft/Right are plain navigation until it's on (#785)
    let practiceFavoriteCardIds = new Set(); // cards this student has starred in the practiced set (#784)
    let practiceStarredOnly = false; // "Starred cards only" settings item (#784)
    let savingFavorite = false;
    let dragSourceRow = null;
    let initialSnapshot = null; // new-set mode only - drives the discard-confirm
    let savedMeta = { title: '', description: '', unitNames: [] }; // existing-set mode - last-autosaved title/description/units

    const TRASH_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="19" height="19"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>';

    /** Escapes quotes too (not just the textContent->innerHTML trick's
     * &, <, >) since callers also interpolate this into double-quoted HTML
     * attributes (data-saved-front/data-saved-back), not just element text
     * content. */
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

    function currentSetTitle() {
        return document.getElementById('my-set-title').value.trim() || 'Untitled set';
    }

    function toastSaved() {
        showNotification(`${currentSetTitle()}, saved`, 'success');
    }

    async function init() {
        if (initialized) return;
        initialized = true;

        document.getElementById('my-sets-new-btn').addEventListener('click', openNewSetEditor);
        document.getElementById('my-set-editor-back').addEventListener('click', handleLeaveEditor);
        document.getElementById('my-set-cancel').addEventListener('click', handleLeaveEditor);
        document.getElementById('my-set-add-card').addEventListener('click', () => {
            const row = addBlankCardRow();
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            row.querySelector('.my-set-card-front').focus();
        });
        document.getElementById('my-set-save').addEventListener('click', () => saveSet(false));
        document.getElementById('my-set-save-practice').addEventListener('click', () => saveSet(true));
        document.getElementById('my-set-practice-existing-btn').addEventListener('click', practiceExistingSet);
        document.getElementById('my-set-delete').addEventListener('click', openDeleteConfirmModal);
        document.getElementById('my-set-delete-confirm-cancel').addEventListener('click', closeDeleteConfirmModal);
        document.getElementById('my-set-delete-confirm-close').addEventListener('click', closeDeleteConfirmModal);
        document.getElementById('my-set-delete-confirm-submit').addEventListener('click', deleteCurrentSet);
        document.getElementById('my-set-title').addEventListener('blur', autosaveMeta);
        document.getElementById('my-set-description').addEventListener('blur', autosaveMeta);
        document.getElementById('my-set-description').addEventListener('input', (event) => autoGrowTextarea(event.target));

        document.getElementById('my-set-access-pill').addEventListener('click', openAccessModal);
        document.getElementById('sfs-access-modal-close').addEventListener('click', closeAccessModal);
        document.getElementById('sfs-access-save').addEventListener('click', saveAccessModal);

        document.getElementById('my-set-unit-dropdown-toggle').addEventListener('click', toggleUnitDropdown);
        document.addEventListener('click', (event) => {
            if (!event.target.closest('#my-set-unit-dropdown')) closeUnitDropdown();
        });

        // blur doesn't bubble, so this has to listen in the capture phase to
        // catch it via delegation from any card's term/definition field
        document.getElementById('my-set-card-editor-list').addEventListener('blur', handleCardFieldBlur, true);

        document.getElementById('my-set-practice-back').addEventListener('click', showList);
        document.getElementById('my-set-practice-flip-card').addEventListener('click', flipPracticeCard);
        // With Practice on, these two become the red X / green check mark
        // buttons (#785); otherwise they're plain Prev/Next.
        document.getElementById('my-set-practice-prev').addEventListener('click', (event) => {
            if (practiceModeEnabled) markCurrentCard('learning');
            else movePractice(practiceIndex - 1, 'prev');
            event.currentTarget.blur();
        });
        document.getElementById('my-set-practice-next').addEventListener('click', (event) => {
            if (practiceModeEnabled) markCurrentCard('known');
            else movePractice(practiceIndex + 1, 'next');
            event.currentTarget.blur();
        });
        // Practice-only "go back one card" - plain navigation, no unmarking.
        document.getElementById('my-set-practice-back-card').addEventListener('click', (event) => {
            if (!practiceMarking) movePractice(practiceIndex - 1, 'prev');
            event.currentTarget.blur();
        });
        // Blurring after each click matters here: without it, focus stays on
        // the button, and a later Space press (meant to flip the card) gets
        // intercepted by the browser's native "activate the focused button"
        // behavior instead - e.g. re-toggling fullscreen right back off.
        document.getElementById('my-set-practice-expand').addEventListener('click', (event) => {
            toggleFullscreenPractice();
            event.currentTarget.blur();
        });
        document.getElementById('my-set-practice-shuffle').addEventListener('click', (event) => {
            togglePracticeShuffle();
            event.currentTarget.blur();
        });
        document.getElementById('my-set-practice-mode-toggle').addEventListener('change', (event) => {
            togglePracticeMode(event.currentTarget.checked);
        });
        document.getElementById('my-set-practice-fullscreen-close').addEventListener('click', (event) => {
            document.getElementById('my-set-practice').classList.remove('sfs-practice-fullscreen');
            event.currentTarget.blur();
        });

        document.getElementById('my-set-practice-settings').addEventListener('click', (event) => {
            event.stopPropagation();
            toggleSettingsMenu();
        });
        document.getElementById('my-set-practice-restart').addEventListener('click', () => {
            closeSettingsMenu();
            openRestartConfirmModal();
        });
        document.getElementById('my-set-practice-starred-only').addEventListener('click', () => {
            closeSettingsMenu();
            toggleStarredOnly();
        });
        document.getElementById('my-set-view-progress').addEventListener('click', (event) => {
            event.stopPropagation();
            toggleProgressMenu();
        });
        document.addEventListener('click', (event) => {
            const wrap = document.getElementById('my-set-practice-settings')?.closest('.sfs-settings-wrap');
            if (wrap && !wrap.contains(event.target)) closeSettingsMenu();
            const progressWrap = document.getElementById('my-set-view-progress')?.closest('.sfs-settings-wrap');
            if (progressWrap && !progressWrap.contains(event.target)) closeProgressMenu();
        });
        document.getElementById('my-set-practice-restart-confirm-close').addEventListener('click', closeRestartConfirmModal);
        document.getElementById('my-set-practice-restart-confirm-cancel').addEventListener('click', closeRestartConfirmModal);
        document.getElementById('my-set-practice-restart-confirm-submit').addEventListener('click', () => {
            closeRestartConfirmModal();
            restartPractice();
        });

        document.getElementById('my-set-practice-complete-relearn').addEventListener('click', practiceStillLearningOnly);
        document.getElementById('my-set-practice-complete-restart').addEventListener('click', restartWholeSetFromComplete);
        document.getElementById('my-set-practice-complete-back').addEventListener('click', () => {
            document.getElementById('my-set-practice-complete').style.display = 'none';
            showList();
        });

        // Blurred after use like the nav/expand/shuffle/restart buttons -
        // these are role="button" spans, which the app-wide focus ring rule
        // ([role="button"]:focus-visible) also covers, so a click here would
        // otherwise leave a blue ring stuck on the icon through every
        // subsequent arrow-key card change (nothing else moves focus away).
        const speakBtn = document.getElementById('my-set-practice-speak-btn');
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

        // Unlike read-aloud, focus is kept here after a click/keypress:
        // aria-pressed changes, and a keyboard user should hear that.
        const starBtn = document.getElementById('my-set-practice-star-btn');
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

        const editBtn = document.getElementById('my-set-practice-edit-btn');
        editBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            openCardEditModal();
            event.currentTarget.blur();
        });
        editBtn.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                openCardEditModal();
            }
        });
        document.getElementById('my-set-card-edit-close').addEventListener('click', closeCardEditModal);
        document.getElementById('my-set-card-edit-cancel').addEventListener('click', closeCardEditModal);
        document.getElementById('my-set-card-edit-save').addEventListener('click', saveCardEdit);

        document.addEventListener('keydown', (event) => {
            if (document.getElementById('my-set-practice').style.display === 'none') return;
            if (document.getElementById('my-set-card-edit-modal').classList.contains('show')) return;
            if (document.getElementById('my-set-practice-restart-confirm-modal').classList.contains('show')) return;
            if (event.key === 'Escape') {
                closeSettingsMenu();
                closeProgressMenu();
                document.getElementById('my-set-practice').classList.remove('sfs-practice-fullscreen');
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
                    movePractice(practiceIndex - 1, 'prev');
                }
                return;
            }
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                if (practiceModeEnabled) {
                    markCurrentCard('known');
                } else {
                    movePractice(practiceIndex + 1, 'next');
                }
                return;
            }
            if (event.target.closest('button, a') && event.target.id !== 'my-set-practice-flip-card') return;
            if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                flipPracticeCard();
            }
        });

        await loadUnits();
        await loadList();
    }

    async function loadUnits() {
        try {
            const courseId = getCurrentCourseId();
            if (!courseId) return;
            const response = await fetch(`/api/courses/${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (!result.success) return;
            units = (result.data?.lectures || []).filter(unit => unit.isPublished);
        } catch (error) {
            console.error('Error loading units for set creation:', error);
        }
    }

    async function loadList() {
        const loading = document.getElementById('my-sets-loading');
        const empty = document.getElementById('my-sets-empty');
        const list = document.getElementById('my-sets-list');
        loading.style.display = '';
        empty.style.display = 'none';
        list.innerHTML = '';

        try {
            const courseId = getCurrentCourseId();
            if (!courseId) throw new Error('No course is selected.');

            const response = await fetch(`/api/student-flashcard-sets/student/mine?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to load your sets');

            const sets = result.data || [];
            if (sets.length === 0) {
                empty.style.display = '';
                return;
            }
            list.innerHTML = sets.map(set => `
                <div class="sfs-set-card sfs-set-card-with-action" data-set-id="${escapeHtml(set.setId)}">
                    <div class="sfs-set-card-main">
                        <div class="sfs-set-card-title">${escapeHtml(set.title)}</div>
                        <div class="sfs-set-card-meta">
                            <span>${escapeHtml(formatUnitNames(set.unitNames))}</span>
                            <span>${set.cards.length} card${set.cards.length === 1 ? '' : 's'}</span>
                            ${set.isPrivate ? '<span class="sfs-badge">Private</span>' : ''}
                            ${set.isAnonymous ? '<span class="sfs-badge">Anonymous to peers</span>' : ''}
                        </div>
                    </div>
                    <button type="button" class="primary-button sfs-set-card-practice-btn" data-set-id="${escapeHtml(set.setId)}">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14" aria-hidden="true"><polygon points="6 4 20 12 6 20"></polygon></svg>
                        Practice
                    </button>
                </div>
            `).join('');
        } catch (error) {
            console.error('Error loading your flashcard sets:', error);
            showNotification(error.message || 'Unable to load your sets', 'error');
        } finally {
            loading.style.display = 'none';
        }
    }

    document.addEventListener('click', (event) => {
        const practiceBtn = event.target.closest('#my-sets-list .sfs-set-card-practice-btn');
        if (practiceBtn) {
            event.stopPropagation();
            practiceSetFromList(practiceBtn.dataset.setId);
            return;
        }
        const card = event.target.closest('#my-sets-list .sfs-set-card');
        if (card) openExistingSetEditor(card.dataset.setId);
    });

    /** Jumps straight into practice from the set list, without opening the
     * editor first - a fresh fetch (same endpoint the editor uses) rather
     * than reading from editor DOM, since the editor isn't open yet here. */
    async function practiceSetFromList(setId) {
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(setId)}?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to load set');
            startPractice(result.data);
        } catch (error) {
            console.error('Error starting practice from list:', error);
            showNotification(error.message || 'Unable to start practice', 'error');
        }
    }

    // ---------- Units dropdown ----------

    function toggleUnitDropdown() {
        const panel = document.getElementById('my-set-unit-picker');
        const isOpen = panel.style.display !== 'none';
        if (isOpen) closeUnitDropdown();
        else openUnitDropdown();
    }

    function openUnitDropdown() {
        document.getElementById('my-set-unit-picker').style.display = '';
        document.getElementById('my-set-unit-dropdown-toggle').setAttribute('aria-expanded', 'true');
    }

    function closeUnitDropdown() {
        document.getElementById('my-set-unit-picker').style.display = 'none';
        document.getElementById('my-set-unit-dropdown-toggle').setAttribute('aria-expanded', 'false');
    }

    function renderUnitPicker(selectedNames) {
        const container = document.getElementById('my-set-unit-picker');
        const selected = new Set(selectedNames || []);
        container.innerHTML = units.map(unit => `
            <label class="my-set-unit-option">
                <span>${escapeHtml(unit.displayName || unit.name)}</span>
                <input type="checkbox" value="${escapeHtml(unit.name)}" ${selected.has(unit.name) ? 'checked' : ''}>
            </label>
        `).join('');
        container.querySelectorAll('input').forEach((input) => {
            input.addEventListener('change', () => {
                updateUnitDropdownLabel();
                autosaveMeta();
            });
        });
        updateUnitDropdownLabel();
    }

    function updateUnitDropdownLabel() {
        const names = getSelectedUnitNames();
        const label = document.getElementById('my-set-unit-dropdown-label');
        if (names.length === 0) {
            label.textContent = 'Select units';
            return;
        }
        if (names.length > 3) {
            label.textContent = `${names.length} units selected`;
            return;
        }
        const displayNames = names.map((name) => {
            const unit = units.find(u => u.name === name);
            return unit ? (unit.displayName || unit.name) : name;
        });
        label.textContent = displayNames.join(', ');
    }

    function getSelectedUnitNames() {
        return Array.from(document.querySelectorAll('#my-set-unit-picker input:checked')).map(input => input.value);
    }

    /** Grows a textarea to fit its content instead of scrolling internally. */
    function autoGrowTextarea(el) {
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
    }

    function updateAccessPillLabel() {
        document.getElementById('my-set-access-pill-label').textContent = `Visibility: ${pendingAccess.isPrivate ? 'Private' : 'Everyone in class'}`;
        applyVisibilityToggleGating();
    }

    // A private set has no classmates to be visible to, so the per-card
    // toggle is meaningless there - only show it once the set is public.
    // Called both on access changes (rows already exist) and right after
    // an existing set's cards are rendered (rows didn't exist yet above).
    function applyVisibilityToggleGating() {
        document.querySelectorAll('.my-set-visibility-row').forEach((row) => {
            row.style.display = pendingAccess.isPrivate ? 'none' : '';
        });
    }

    // ---------- Dirty tracking for NEW (unsaved) sets only ----------
    // Existing sets autosave everything, so there's nothing to discard there.

    function captureSnapshot() {
        return JSON.stringify({
            title: document.getElementById('my-set-title').value,
            description: document.getElementById('my-set-description').value,
            unitNames: getSelectedUnitNames().slice().sort(),
            isPrivate: pendingAccess.isPrivate,
            isAnonymous: pendingAccess.isAnonymous,
            cards: Array.from(document.querySelectorAll('#my-set-card-editor-list .my-set-card-row')).map(row => ({
                front: row.querySelector('.my-set-card-front').value,
                back: row.querySelector('.my-set-card-back').value
            }))
        });
    }

    function markClean() {
        initialSnapshot = captureSnapshot();
    }

    function isDirty() {
        return initialSnapshot !== null && captureSnapshot() !== initialSnapshot;
    }

    function handleLeaveEditor() {
        // Existing sets autosave every field, so the back arrow/Cancel can
        // just leave - there's nothing left to lose. Only a brand new,
        // never-created set has anything to confirm discarding.
        if (!editingSetId) {
            if (isDirty() && !window.confirm('Discard your changes?')) return;
        }
        showList();
    }

    function showList() {
        document.getElementById('my-sets-new-btn').style.display = '';
        document.getElementById('my-set-editor').style.display = 'none';
        document.getElementById('my-set-practice').style.display = 'none';
        document.getElementById('my-set-practice-complete').style.display = 'none';
        document.getElementById('my-sets-list').style.display = '';
        editingSetId = null;
        initialSnapshot = null;
        loadList();
    }

    function setEditorMode(isNew) {
        document.getElementById('my-set-new-actions').style.display = isNew ? '' : 'none';
        document.getElementById('my-set-delete').style.display = isNew ? 'none' : '';
        document.getElementById('my-set-practice-existing-btn').style.display = isNew ? 'none' : '';
    }

    /** Practicing an already-saved set reads straight from the editor's own
     * rows rather than refetching, so it reflects any unblurred edits too. */
    function practiceExistingSet() {
        const cardRows = Array.from(document.querySelectorAll('#my-set-card-editor-list .my-set-card-row-existing'));
        const cards = cardRows.map(row => ({
            cardId: row.dataset.cardId,
            front: row.querySelector('.my-set-card-front').value,
            back: row.querySelector('.my-set-card-back').value,
            visible: row.querySelector('.my-set-visibility-checkbox').checked
        }));
        startPractice({
            setId: editingSetId,
            title: document.getElementById('my-set-title').value,
            description: document.getElementById('my-set-description').value,
            cards
        });
    }

    function openNewSetEditor() {
        editingSetId = null;
        pendingAccess = { isPrivate: false, isAnonymous: false };
        document.getElementById('my-sets-new-btn').style.display = 'none';
        document.getElementById('my-sets-list').style.display = 'none';
        document.getElementById('my-sets-empty').style.display = 'none';
        document.getElementById('my-set-practice').style.display = 'none';
        document.getElementById('my-set-editor').style.display = '';
        document.getElementById('my-set-title').value = '';
        document.getElementById('my-set-description').value = '';
        autoGrowTextarea(document.getElementById('my-set-description'));
        setEditorMode(true);
        updateAccessPillLabel();
        renderUnitPicker([]);

        const cardListEl = document.getElementById('my-set-card-editor-list');
        cardListEl.innerHTML = '';
        addBlankCardRow();
        markClean();
    }

    function renumberRows() {
        const cardListEl = document.getElementById('my-set-card-editor-list');
        Array.from(cardListEl.children).forEach((row, index) => {
            const numberEl = row.querySelector('.my-set-card-number');
            if (numberEl) numberEl.textContent = String(index + 1);
        });
    }

    function addBlankCardRow() {
        const cardListEl = document.getElementById('my-set-card-editor-list');
        const row = document.createElement('div');
        row.className = 'my-set-card-row';
        row.draggable = true;
        row.innerHTML = `
            <span class="my-set-card-number"></span>
            <div class="my-set-card-fields">
                <div class="my-set-card-field">
                    <textarea class="my-set-card-front" rows="2" maxlength="300" placeholder="Term"></textarea>
                    <label>Term</label>
                </div>
                <div class="my-set-card-field">
                    <textarea class="my-set-card-back" rows="2" maxlength="1200" placeholder="Definition"></textarea>
                    <label>Definition</label>
                </div>
            </div>
            <div class="my-set-card-row-side">
                <button type="button" class="my-set-drag-handle" aria-hidden="true" tabindex="-1" title="Drag to reorder">⠿</button>
                <button type="button" class="my-set-remove-row" aria-label="Remove card" title="Remove card">${TRASH_ICON_SVG}</button>
            </div>
        `;
        row.querySelector('.my-set-remove-row').addEventListener('click', () => { row.remove(); renumberRows(); });
        attachDragHandlers(row);
        cardListEl.appendChild(row);
        renumberRows();
        return row;
    }

    async function openExistingSetEditor(setId) {
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(setId)}?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to load set');

            const set = result.data;
            editingSetId = setId;
            pendingAccess = { isPrivate: set.isPrivate === true, isAnonymous: set.isAnonymous === true };
            savedMeta = { title: set.title, description: set.description || '', unitNames: (set.unitNames || []).slice() };
            document.getElementById('my-sets-new-btn').style.display = 'none';
            document.getElementById('my-sets-list').style.display = 'none';
            document.getElementById('my-sets-empty').style.display = 'none';
            document.getElementById('my-set-practice').style.display = 'none';
            document.getElementById('my-set-editor').style.display = '';
            document.getElementById('my-set-title').value = set.title;
            document.getElementById('my-set-description').value = set.description || '';
            autoGrowTextarea(document.getElementById('my-set-description'));
            setEditorMode(false);
            updateAccessPillLabel();
            renderUnitPicker(set.unitNames);

            const cardListEl = document.getElementById('my-set-card-editor-list');
            cardListEl.innerHTML = set.cards.map(renderExistingCardRow).join('');
            applyVisibilityToggleGating();
            cardListEl.querySelectorAll('.my-set-card-row-existing').forEach((row) => {
                attachDragHandlers(row);
                attachExistingRowHandlers(row);
            });
            renumberRows();
        } catch (error) {
            console.error('Error opening set editor:', error);
            showNotification(error.message || 'Unable to open this set', 'error');
        }
    }

    function flagStatusText(card) {
        if (card.flag?.status === 'pending') return `<p class="my-set-flag-notice">Your instructor flagged this card ("${escapeHtml(card.flag.reason)}"${card.flag.note ? `: ${escapeHtml(card.flag.note)}` : ''}). Edit it to resubmit for review.</p>`;
        if (card.flag?.status === 'resubmitted') return '<p class="my-set-flag-notice">Waiting for your instructor to re-review your fix.</p>';
        return '';
    }

    function openReportsText(card) {
        const openReports = (card.reports || []).filter(report => report.status === 'open');
        if (openReports.length === 0) return '';
        return openReports.map(report => `
            <div class="my-set-report-notice">
                <p>A classmate reported this card as "${escapeHtml(report.reason)}"${report.comment ? `: ${escapeHtml(report.comment)}` : ''}.</p>
                <button type="button" class="secondary-button my-set-dismiss-report" data-card-id="${escapeHtml(card.cardId)}" data-report-id="${escapeHtml(report.reportId)}">Dismiss report</button>
            </div>
        `).join('');
    }

    function renderExistingCardRow(card) {
        return `
            <div class="my-set-card-row my-set-card-row-existing" draggable="true" data-card-id="${escapeHtml(card.cardId)}"
                 data-saved-front="${escapeHtml(card.front)}" data-saved-back="${escapeHtml(card.back)}">
                <span class="my-set-card-number"></span>
                <div class="my-set-card-fields">
                    <div class="my-set-card-field">
                        <textarea class="my-set-card-front" rows="2" maxlength="300">${escapeHtml(card.front)}</textarea>
                        <label>Term</label>
                    </div>
                    <div class="my-set-card-field">
                        <textarea class="my-set-card-back" rows="2" maxlength="1200">${escapeHtml(card.back)}</textarea>
                        <label>Definition</label>
                    </div>
                    <div class="my-set-visibility-row">
                        <label class="my-set-toggle">
                            <span>Visible to classmates</span>
                            <input type="checkbox" class="my-set-visibility-checkbox" ${card.hiddenByAuthor ? '' : 'checked'}>
                            <span class="my-set-toggle-slider"></span>
                        </label>
                    </div>
                    <div class="my-set-card-row-notices">
                        ${flagStatusText(card)}
                        ${openReportsText(card)}
                    </div>
                </div>
                <div class="my-set-card-row-side">
                    <button type="button" class="my-set-drag-handle" aria-hidden="true" tabindex="-1" title="Drag to reorder">⠿</button>
                    <button type="button" class="my-set-delete-row" aria-label="Delete card" title="Delete card">${TRASH_ICON_SVG}</button>
                </div>
            </div>
        `;
    }

    function attachExistingRowHandlers(row) {
        const cardId = row.dataset.cardId;
        row.querySelector('.my-set-visibility-checkbox').addEventListener('change', (event) => {
            toggleHidden(cardId, !event.target.checked);
        });
        row.querySelector('.my-set-delete-row').addEventListener('click', () => deleteCard(cardId));
        row.querySelectorAll('.my-set-dismiss-report').forEach((btn) => {
            btn.addEventListener('click', () => dismissReport(btn.dataset.cardId, btn.dataset.reportId));
        });
    }

    // ---------- Drag-to-reorder, with a FLIP glide as cards shift live ----------

    function animateCardMove(mutate) {
        const list = document.getElementById('my-set-card-editor-list');
        const rows = Array.from(list.children);
        const firstRects = new Map(rows.map(row => [row, row.getBoundingClientRect()]));

        mutate();

        Array.from(list.children).forEach((row) => {
            if (row.classList.contains('dragging')) return; // the dragged card follows the pointer, not this glide
            const first = firstRects.get(row);
            if (!first) return;
            const last = row.getBoundingClientRect();
            const deltaY = first.top - last.top;
            if (Math.abs(deltaY) < 0.5) return;
            row.style.transition = 'none';
            row.style.transform = `translateY(${deltaY}px)`;
            requestAnimationFrame(() => {
                row.style.transition = 'transform 220ms ease';
                row.style.transform = '';
            });
        });
    }

    function attachDragHandlers(row) {
        row.addEventListener('dragstart', () => {
            dragSourceRow = row;
            row.classList.add('dragging');
        });
        row.addEventListener('dragend', () => {
            row.classList.remove('dragging');
            dragSourceRow = null;
            renumberRows();
            persistCardOrderIfEditing();
        });
        row.addEventListener('dragover', (event) => {
            event.preventDefault();
            if (!dragSourceRow || dragSourceRow === row) return;
            const rect = row.getBoundingClientRect();
            const isAfter = (event.clientY - rect.top) > rect.height / 2;
            animateCardMove(() => {
                if (isAfter) row.after(dragSourceRow); else row.before(dragSourceRow);
                renumberRows();
            });
        });
        row.addEventListener('drop', (event) => event.preventDefault());
    }

    async function persistCardOrderIfEditing() {
        if (!editingSetId) return;
        const cardIds = Array.from(document.querySelectorAll('#my-set-card-editor-list .my-set-card-row-existing'))
            .map(row => row.dataset.cardId);
        if (cardIds.length === 0) return;

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}/cards/reorder`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, cardIds })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to save card order');
            toastSaved();
        } catch (error) {
            console.error('Error saving card order:', error);
            showNotification(error.message || 'Unable to save card order', 'error');
        }
    }

    // ---------- Manage access popup ----------

    function openAccessModal() {
        document.querySelector(`input[name="sfs-access-visibility"][value="${pendingAccess.isPrivate ? 'private' : 'everyone'}"]`).checked = true;
        document.getElementById('sfs-access-anonymous').checked = pendingAccess.isAnonymous;
        document.getElementById('sfs-access-modal').classList.add('show');
    }

    function closeAccessModal() {
        document.getElementById('sfs-access-modal').classList.remove('show');
    }

    async function saveAccessModal() {
        const visibility = document.querySelector('input[name="sfs-access-visibility"]:checked').value;
        pendingAccess = {
            isPrivate: visibility === 'private',
            isAnonymous: document.getElementById('sfs-access-anonymous').checked
        };
        updateAccessPillLabel();
        closeAccessModal();

        if (editingSetId) {
            try {
                const courseId = getCurrentCourseId();
                const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ courseId, isAnonymous: pendingAccess.isAnonymous, isPrivate: pendingAccess.isPrivate })
                });
                const result = await response.json();
                if (!result.success) throw new Error(result.message || 'Unable to save access settings');
                toastSaved();
            } catch (error) {
                console.error('Error saving access settings:', error);
                showNotification(error.message || 'Unable to save access settings', 'error');
            }
        }
    }

    // ---------- Autosave (existing sets only) ----------

    async function autosaveMeta() {
        if (!editingSetId) return;
        const title = document.getElementById('my-set-title').value;
        const description = document.getElementById('my-set-description').value;
        const unitNames = getSelectedUnitNames();
        if (unitNames.length === 0) return; // mid-change (e.g. switching units) - wait for at least one

        const sameTitle = title === savedMeta.title;
        const sameDescription = description === savedMeta.description;
        const sameUnits = unitNames.slice().sort().join(' ') === savedMeta.unitNames.slice().sort().join(' ');
        if (sameTitle && sameDescription && sameUnits) return;

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, title, description, unitNames })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to save set details');
            savedMeta = { title, description, unitNames };
            toastSaved();
        } catch (error) {
            console.error('Error autosaving set details:', error);
            showNotification(error.message || 'Unable to save set details', 'error');
        }
    }

    function handleCardFieldBlur(event) {
        if (!editingSetId) return; // new-set mode: cards are batched into the Create POST
        if (!event.target.matches('.my-set-card-front, .my-set-card-back')) return;
        const row = event.target.closest('.my-set-card-row');
        if (!row) return;
        if (row.classList.contains('my-set-card-row-existing')) {
            autosaveExistingCard(row);
        } else {
            autosaveNewCardIfReady(row);
        }
    }

    async function autosaveExistingCard(row) {
        const cardId = row.dataset.cardId;
        const front = row.querySelector('.my-set-card-front').value;
        const back = row.querySelector('.my-set-card-back').value;
        if (front === row.dataset.savedFront && back === row.dataset.savedBack) return;
        if (!front.trim() || !back.trim()) return; // keep waiting until both are filled in

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}/cards/${encodeURIComponent(cardId)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, front, back })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to save card');

            row.dataset.savedFront = front;
            row.dataset.savedBack = back;
            const updatedCard = (result.data.cards || []).find(card => card.cardId === cardId);
            if (updatedCard) {
                row.querySelector('.my-set-card-row-notices').innerHTML = flagStatusText(updatedCard) + openReportsText(updatedCard);
                row.querySelectorAll('.my-set-dismiss-report').forEach((btn) => {
                    btn.addEventListener('click', () => dismissReport(btn.dataset.cardId, btn.dataset.reportId));
                });
            }
            toastSaved();
        } catch (error) {
            console.error('Error autosaving card:', error);
            showNotification(error.message || 'Unable to save card', 'error');
        }
    }

    async function autosaveNewCardIfReady(row) {
        const front = row.querySelector('.my-set-card-front').value;
        const back = row.querySelector('.my-set-card-back').value;
        if (!front.trim() || !back.trim()) return;

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}/cards`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, front, back })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to add card');
            toastSaved();
            await openExistingSetEditor(editingSetId);
        } catch (error) {
            console.error('Error autosaving new card:', error);
            showNotification(error.message || 'Unable to add card', 'error');
        }
    }

    // ---------- Create (new sets only) ----------

    async function saveSet(andPractice) {
        const title = document.getElementById('my-set-title').value;
        const description = document.getElementById('my-set-description').value;
        const unitNames = getSelectedUnitNames();
        const courseId = getCurrentCourseId();

        if (unitNames.length === 0) {
            // 'info' (not 'error') so this friendly nudge auto-dismisses instead
            // of sitting on screen until the student manually closes it.
            showNotification('Pick at least one unit this set covers', 'info');
            return;
        }

        const cardRows = Array.from(document.querySelectorAll('#my-set-card-editor-list .my-set-card-row'));
        const cards = cardRows.map(row => ({
            front: row.querySelector('.my-set-card-front').value,
            back: row.querySelector('.my-set-card-back').value
        })).filter(card => card.front.trim() && card.back.trim());

        if (cards.length === 0) {
            showNotification('Add at least one card with both a front and back', 'info');
            return;
        }

        try {
            const response = await fetch('/api/student-flashcard-sets/student', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, title, description, unitNames, isAnonymous: pendingAccess.isAnonymous, isPrivate: pendingAccess.isPrivate, cards })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to create set');

            initialSnapshot = null;
            if (andPractice) {
                startPractice(result.data);
            } else {
                showNotification('Set created and shared', 'success');
                showList();
            }
        } catch (error) {
            console.error('Error saving set:', error);
            showNotification(error.message || 'Unable to save set', 'error');
        }
    }

    function openDeleteConfirmModal() {
        if (!editingSetId) return;
        document.getElementById('my-set-delete-confirm-modal').classList.add('show');
    }

    function closeDeleteConfirmModal() {
        document.getElementById('my-set-delete-confirm-modal').classList.remove('show');
    }

    async function deleteCurrentSet() {
        if (!editingSetId) return;
        closeDeleteConfirmModal();

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}?courseId=${encodeURIComponent(courseId)}`, {
                method: 'DELETE',
                credentials: 'include'
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to delete set');
            showNotification('Set deleted', 'success');
            showList();
        } catch (error) {
            console.error('Error deleting set:', error);
            showNotification(error.message || 'Unable to delete set', 'error');
        }
    }

    async function toggleHidden(cardId, hidden) {
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}/cards/${encodeURIComponent(cardId)}/hidden`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, hidden })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to update card');
            toastSaved();
        } catch (error) {
            console.error('Error toggling card visibility:', error);
            showNotification(error.message || 'Unable to update card', 'error');
        }
    }

    async function deleteCard(cardId) {
        if (!window.confirm('Delete this card?')) return;
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}/cards/${encodeURIComponent(cardId)}?courseId=${encodeURIComponent(courseId)}`, {
                method: 'DELETE',
                credentials: 'include'
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to delete card');
            showNotification('Card deleted', 'success');
            await openExistingSetEditor(editingSetId);
        } catch (error) {
            console.error('Error deleting card:', error);
            showNotification(error.message || 'Unable to delete card', 'error');
        }
    }

    async function dismissReport(cardId, reportId) {
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(editingSetId)}/cards/${encodeURIComponent(cardId)}/reports/${encodeURIComponent(reportId)}/dismiss`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to dismiss report');
            showNotification('Report dismissed', 'success');
            await openExistingSetEditor(editingSetId);
        } catch (error) {
            console.error('Error dismissing report:', error);
            showNotification(error.message || 'Unable to dismiss report', 'error');
        }
    }

    // ---------- Practice (right after "Create and practice") ----------

    function startPractice(set) {
        // Captured before clearing editingSetId - the edit-card modal needs
        // it for the save request even though we're no longer "editing" in
        // the form sense.
        practiceSetId = set.setId;
        editingSetId = null;
        practiceAllCards = (set.cards || []).filter(card => card.visible !== false && !card.hiddenByAuthor);
        practiceCards = practiceAllCards.slice();
        practiceOriginalOrder = practiceCards.slice();
        practiceShuffleEnabled = false;
        practiceIndex = 0;
        practiceFlipped = false;
        practiceHasFlippedOnce = false;
        practiceMastery = {};
        practiceModeEnabled = false;
        document.getElementById('my-set-practice-mode-toggle').checked = false;
        applyPracticeModeUI();
        document.getElementById('my-set-practice-flash').classList.remove('show');
        document.getElementById('my-sets-new-btn').style.display = 'none';
        document.getElementById('my-set-editor').style.display = 'none';
        document.getElementById('my-sets-list').style.display = 'none';
        document.getElementById('my-set-practice-complete').style.display = 'none';
        document.getElementById('my-set-practice').style.display = '';
        document.getElementById('my-set-practice').classList.remove('sfs-practice-fullscreen');
        document.getElementById('my-set-practice-title').textContent = set.title;
        practiceFavoriteCardIds = new Set();
        practiceStarredOnly = false;
        updateStarredOnlyMenuItem();
        renderPracticeCard();
        loadPracticeMastery();
        loadPracticeFavorites();
    }

    /** Prior mastery, carried across sessions/devices (#785) - loaded after
     * the first card is already showing, so a slow request never delays
     * entering practice; it only affects the completion-screen tally for
     * cards the student doesn't re-mark this session. */
    async function loadPracticeMastery() {
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(practiceSetId)}/mastery?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (result.success) practiceMastery = result.data || {};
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
        const card = practiceCards[practiceIndex];
        if (!card || !card.cardId || practiceMarking) return;

        practiceMarking = true;
        updateNavButtons();
        let unlockLater = false;
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(practiceSetId)}/cards/${encodeURIComponent(card.cardId)}/mastery`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, rating })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to save progress');

            practiceMastery[card.cardId] = rating;
            showMasteryFlash(rating);
            unlockLater = true;
            // "Know it" sends the card off to the right, "Still learning" to
            // the left - the same sides as the check / X buttons. The 'prev'
            // exit animation is the rightward one, 'next' the leftward one.
            const exitDirection = rating === 'known' ? 'prev' : 'next';
            const unlock = () => {
                practiceMarking = false;
                updateNavButtons();
            };
            if (practiceIndex >= practiceCards.length - 1) {
                // The last card slides to the back like every other one
                // before the completion screen replaces it, with a short
                // pause so the flash over it can still be read.
                slidePracticeCardAway(exitDirection, () => {
                    window.setTimeout(() => {
                        document.getElementById('my-set-practice-flip-card').classList.remove('sfs-card-exit-next', 'sfs-card-exit-prev');
                        showPracticeComplete();
                        unlock();
                    }, 180);
                });
            } else {
                movePractice(practiceIndex + 1, exitDirection, unlock);
            }
        } catch (error) {
            console.error('Error saving flashcard mastery:', error);
            showNotification(error.message || 'Unable to save progress', 'error');
        } finally {
            if (!unlockLater) {
                practiceMarking = false;
                updateNavButtons();
            }
        }
    }

    /** A card the student never got to this session keeps no entry here,
     * which counts as "still learning" below - an unconfirmed card is never
     * silently treated as known. */
    function showPracticeComplete() {
        const knownCount = practiceCards.filter(card => practiceMastery[card.cardId] === 'known').length;
        const learningCount = practiceCards.length - knownCount;

        document.getElementById('my-set-practice').style.display = 'none';
        document.getElementById('my-set-practice').classList.remove('sfs-practice-fullscreen');
        document.getElementById('my-set-practice-complete').style.display = '';
        document.getElementById('my-set-complete-known-count').textContent = String(knownCount);
        document.getElementById('my-set-complete-learning-count').textContent = String(learningCount);

        const relearnBtn = document.getElementById('my-set-practice-complete-relearn');
        relearnBtn.closest('.sfs-complete-action').style.display = learningCount === 0 ? 'none' : '';
    }

    /** Narrows the working deck to only the cards NOT marked "known" and
     * loops back through the same practice flow - the "repractice just the
     * ones you haven't learned yet" the issue asks for. */
    function practiceStillLearningOnly() {
        const stillLearning = practiceCards.filter(card => practiceMastery[card.cardId] !== 'known');
        if (!stillLearning.length) return;

        practiceCards = stillLearning;
        practiceOriginalOrder = practiceCards.slice();
        practiceShuffleEnabled = false;
        practiceIndex = 0;
        practiceFlipped = false;
        practiceHasFlippedOnce = false;
        document.getElementById('my-set-practice-complete').style.display = 'none';
        document.getElementById('my-set-practice').style.display = '';
        renderPracticeCard();
    }

    /** Back to every card in the set, not just whatever subset a relearn
     * round narrowed down to - existing marks are kept, only the position
     * resets, same as the mid-session "Restart flashcards" settings item. */
    function restartWholeSetFromComplete() {
        practiceCards = baseDeck();
        practiceOriginalOrder = practiceCards.slice();
        practiceShuffleEnabled = false;
        practiceIndex = 0;
        practiceFlipped = false;
        practiceHasFlippedOnce = false;
        document.getElementById('my-set-practice-complete').style.display = 'none';
        document.getElementById('my-set-practice').style.display = '';
        renderPracticeCard();
    }

    function renderPracticeCard() {
        const card = practiceCards[practiceIndex];
        const frontContent = document.getElementById('my-set-practice-content-front');
        const backContent = document.getElementById('my-set-practice-content-back');
        const flipCardEl = document.getElementById('my-set-practice-flip-card');

        frontContent.textContent = card ? card.front : 'No cards to practice yet.';
        backContent.textContent = card ? card.back : '';
        flipCardEl.classList.toggle('is-flipped', practiceFlipped);
        flipCardEl.setAttribute('aria-pressed', String(practiceFlipped));

        updateNavButtons();
        document.getElementById('my-set-practice-progress').textContent = practiceCards.length
            ? `${practiceIndex + 1}/${practiceCards.length}`
            : '';

        const hint = flipCardEl.querySelector('.sfs-flip-hint');
        if (hint) hint.style.display = practiceHasFlippedOnce ? 'none' : '';

        document.getElementById('my-set-practice-edit-btn').style.display = card && card.cardId ? '' : 'none';

        // Read-aloud only ever reads the term, so it has nothing to do once
        // the card is flipped to its definition side.
        document.getElementById('my-set-practice-speak-btn').style.display = practiceFlipped ? 'none' : '';
        renderStarButton(card);
    }

    // ---------- Starred cards (#784) ----------

    /** Loaded after the first card is showing, like loadPracticeMastery, so
     * a slow request never delays entering practice. */
    async function loadPracticeFavorites() {
        const setId = practiceSetId;
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(setId)}/favorites?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
            const result = await response.json();
            if (result.success && setId === practiceSetId) {
                practiceFavoriteCardIds = new Set((result.data && result.data.cardIds) || []);
                renderStarButton(practiceCards[practiceIndex]);
            }
        } catch (error) {
            console.error('Error loading starred flashcards:', error);
        }
    }

    function renderStarButton(card) {
        const starBtn = document.getElementById('my-set-practice-star-btn');
        if (!card || !card.cardId) {
            starBtn.style.display = 'none';
            return;
        }
        const starred = practiceFavoriteCardIds.has(card.cardId);
        starBtn.style.display = '';
        starBtn.classList.toggle('is-starred', starred);
        starBtn.setAttribute('aria-pressed', String(starred));
        starBtn.title = starred ? 'Unstar this card' : 'Star this card';
    }

    async function toggleFavorite() {
        const card = practiceCards[practiceIndex];
        if (!card || !card.cardId || !practiceSetId || savingFavorite) return;

        const favorited = !practiceFavoriteCardIds.has(card.cardId);
        savingFavorite = true;
        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(practiceSetId)}/cards/${encodeURIComponent(card.cardId)}/favorite`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, favorited })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to save star');

            if (favorited) practiceFavoriteCardIds.add(card.cardId);
            else practiceFavoriteCardIds.delete(card.cardId);
            renderStarButton(practiceCards[practiceIndex]);
        } catch (error) {
            console.error('Error saving starred flashcard:', error);
            showNotification(error.message || 'Unable to save star', 'error');
        } finally {
            savingFavorite = false;
        }
    }

    /** Every card, or only the starred ones while "Starred cards only" is on. */
    function baseDeck() {
        return practiceStarredOnly
            ? practiceAllCards.filter(card => practiceFavoriteCardIds.has(card.cardId))
            : practiceAllCards.slice();
    }

    function updateStarredOnlyMenuItem() {
        document.getElementById('my-set-practice-starred-only').setAttribute('aria-checked', String(practiceStarredOnly));
    }

    /** Narrows practice to the starred cards (or back to the whole set). A
     * card unstarred mid-round stays in that round; it drops out next time
     * the deck is rebuilt (restart, or toggling this again). */
    function toggleStarredOnly() {
        if (!practiceStarredOnly && !practiceAllCards.some(card => practiceFavoriteCardIds.has(card.cardId))) {
            showNotification('Star a card first to study only your starred cards.', 'info');
            return;
        }
        practiceStarredOnly = !practiceStarredOnly;
        updateStarredOnlyMenuItem();
        practiceCards = baseDeck();
        practiceOriginalOrder = practiceCards.slice();
        practiceShuffleEnabled = false;
        document.getElementById('my-set-practice-shuffle').setAttribute('aria-pressed', 'false');
        practiceIndex = 0;
        practiceFlipped = false;
        practiceHasFlippedOnce = false;
        document.getElementById('my-set-practice-complete').style.display = 'none';
        document.getElementById('my-set-practice').style.display = '';
        renderPracticeCard();
        showShuffleToast(practiceStarredOnly ? 'Starred cards only' : 'All cards');
    }

    function toggleFullscreenPractice() {
        document.getElementById('my-set-practice').classList.toggle('sfs-practice-fullscreen');
    }

    function flipPracticeCard() {
        if (!practiceCards[practiceIndex]) return;
        practiceFlipped = !practiceFlipped;
        practiceHasFlippedOnce = true;
        renderPracticeCard();
    }

    /** Reads whichever face is currently showing - the term if the card is
     * still unflipped, the definition once it's flipped. Browser-native, no
     * server round-trip. */
    /** Term-only (the button itself is hidden once flipped to the
     * definition side). */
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

    function openCardEditModal() {
        const card = practiceCards[practiceIndex];
        if (!card || !card.cardId) return;
        document.getElementById('my-set-card-edit-front').value = card.front;
        document.getElementById('my-set-card-edit-back').value = card.back;
        document.getElementById('my-set-card-edit-modal').classList.add('show');
    }

    function closeCardEditModal() {
        document.getElementById('my-set-card-edit-modal').classList.remove('show');
    }

    async function saveCardEdit() {
        const card = practiceCards[practiceIndex];
        if (!card || !card.cardId || !practiceSetId) return;

        const front = document.getElementById('my-set-card-edit-front').value;
        const back = document.getElementById('my-set-card-edit-back').value;
        if (!front.trim() || !back.trim()) {
            showNotification('Term and definition cannot be empty', 'info');
            return;
        }

        try {
            const courseId = getCurrentCourseId();
            const response = await fetch(`/api/student-flashcard-sets/student/${encodeURIComponent(practiceSetId)}/cards/${encodeURIComponent(card.cardId)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId, front, back })
            });
            const result = await response.json();
            if (!result.success) throw new Error(result.message || 'Unable to update card');

            // The server resets this card's mastery when its text actually
            // changed (#785) - mirror that so the progress tally matches.
            const saved = (result.data && Array.isArray(result.data.cards))
                ? result.data.cards.find(c => c.cardId === card.cardId)
                : null;
            const savedFront = saved ? saved.front : front;
            const savedBack = saved ? saved.back : back;
            if (savedFront !== card.front || savedBack !== card.back) {
                delete practiceMastery[card.cardId];
            }
            card.front = savedFront;
            card.back = savedBack;
            closeCardEditModal();
            renderPracticeCard();
            showNotification('Card updated', 'success');
        } catch (error) {
            console.error('Error updating card from practice view:', error);
            showNotification(error.message || 'Unable to update card', 'error');
        }
    }

    /** A toggle, not a one-shot reorder: turning it on shuffles (Fisher-
     * Yates) and remembers that state; turning it off restores the order
     * the set actually loaded in. Either way jumps back to the first card
     * so "where am I" stays unambiguous across the reorder. */
    function togglePracticeShuffle() {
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
        document.getElementById('my-set-practice-shuffle').setAttribute('aria-pressed', String(practiceShuffleEnabled));
        showShuffleToast(practiceShuffleEnabled ? 'Card shuffle is ON' : 'Card shuffle is OFF');
    }

    function showShuffleToast(message) {
        const toast = document.getElementById('my-set-practice-shuffle-toast');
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
        document.getElementById('my-set-practice').classList.toggle('sfs-practice-on', practiceModeEnabled);
        document.getElementById('my-set-practice-back-card').style.display = practiceModeEnabled ? '' : 'none';
        document.getElementById('my-set-progress-wrap').style.display = practiceModeEnabled ? '' : 'none';
        updateNavButtons();
    }

    function updateNavButtons() {
        const prev = document.getElementById('my-set-practice-prev');
        const next = document.getElementById('my-set-practice-next');
        const back = document.getElementById('my-set-practice-back-card');
        if (practiceModeEnabled) {
            const noCard = !practiceCards[practiceIndex];
            prev.disabled = noCard || practiceMarking;
            next.disabled = noCard || practiceMarking;
            prev.setAttribute('aria-label', 'Mark as still learning');
            next.setAttribute('aria-label', 'Mark as known');
            prev.title = 'Still learning';
            next.title = 'Know it';
        } else {
            prev.disabled = practiceIndex <= 0;
            next.disabled = practiceIndex >= practiceCards.length - 1;
            prev.setAttribute('aria-label', 'Previous card');
            next.setAttribute('aria-label', 'Next card');
            prev.removeAttribute('title');
            next.removeAttribute('title');
        }
        back.disabled = practiceIndex <= 0 || practiceMarking;
    }

    /** Big, brief confirmation of the mark just made (#785) - distinct from
     * the small persistent status badge, which is about "what is this card
     * marked as" any time you look at it, not the instant you mark it. */
    function showMasteryFlash(rating) {
        const flash = document.getElementById('my-set-practice-flash');
        flash.textContent = rating === 'known' ? 'Know' : 'Still learning';
        flash.className = `sfs-mastery-flash show ${rating === 'known' ? 'known' : 'learning'}`;
        clearTimeout(flash._hideTimer);
        flash._hideTimer = window.setTimeout(() => flash.classList.remove('show'), 350);
    }

    function toggleSettingsMenu() {
        const menu = document.getElementById('my-set-practice-settings-menu');
        const isOpen = menu.style.display !== 'none';
        if (isOpen) {
            closeSettingsMenu();
        } else {
            menu.style.display = '';
            document.getElementById('my-set-practice-settings').setAttribute('aria-expanded', 'true');
            document.getElementById('my-set-practice-restart').focus();
        }
    }

    function closeSettingsMenu() {
        document.getElementById('my-set-practice-settings-menu').style.display = 'none';
        document.getElementById('my-set-practice-settings').setAttribute('aria-expanded', 'false');
    }

    /** Mid-session tally (#785) - "cards left" counts cards with no mastery
     * entry at all yet, distinct from the completion screen's tally (where
     * that's always 0, since every card gets marked by the time it shows). */
    function updateProgressMenu() {
        const known = practiceCards.filter(card => practiceMastery[card.cardId] === 'known').length;
        const learning = practiceCards.filter(card => practiceMastery[card.cardId] === 'learning').length;
        const left = practiceCards.length - known - learning;
        document.getElementById('my-set-progress-known').textContent = String(known);
        document.getElementById('my-set-progress-learning').textContent = String(learning);
        document.getElementById('my-set-progress-left').textContent = String(left);
    }

    function toggleProgressMenu() {
        const menu = document.getElementById('my-set-progress-menu');
        const isOpen = menu.style.display !== 'none';
        if (isOpen) {
            closeProgressMenu();
        } else {
            updateProgressMenu();
            menu.style.display = '';
            document.getElementById('my-set-view-progress').setAttribute('aria-expanded', 'true');
        }
    }

    function closeProgressMenu() {
        document.getElementById('my-set-progress-menu').style.display = 'none';
        document.getElementById('my-set-view-progress').setAttribute('aria-expanded', 'false');
    }

    function openRestartConfirmModal() {
        document.getElementById('my-set-practice-restart-confirm-modal').classList.add('show');
    }

    function closeRestartConfirmModal() {
        document.getElementById('my-set-practice-restart-confirm-modal').classList.remove('show');
    }

    function restartPractice() {
        practiceIndex = 0;
        practiceFlipped = false;
        practiceHasFlippedOnce = false;
        renderPracticeCard();
    }

    /** Slides/tilts the current card away like it's being tucked behind the
     * deck, swaps the content, then pops the new card back in. */
    function movePractice(index, direction, onDone) {
        if (index < 0 || index >= practiceCards.length) {
            if (onDone) onDone();
            return;
        }
        const flipCardEl = document.getElementById('my-set-practice-flip-card');
        const exitClass = direction === 'prev' ? 'sfs-card-exit-prev' : 'sfs-card-exit-next';
        slidePracticeCardAway(direction, () => {
            practiceIndex = index;
            renderPracticeCard();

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
    function slidePracticeCardAway(direction, then) {
        const flipCardEl = document.getElementById('my-set-practice-flip-card');
        const exitClass = direction === 'prev' ? 'sfs-card-exit-prev' : 'sfs-card-exit-next';

        // Snap back to the front face instantly before sliding away - without
        // this, a card left flipped when you navigate away still shows its
        // back face throughout the whole 220ms exit animation (the 3D flip
        // itself takes 950ms, so un-flipping as part of the normal render
        // cycle below is nowhere near done by the time the card is gone).
        if (practiceFlipped) {
            const innerEl = document.getElementById('my-set-practice-flip-card-inner');
            innerEl.style.transition = 'none';
            practiceFlipped = false;
            flipCardEl.classList.remove('is-flipped');
            flipCardEl.setAttribute('aria-pressed', 'false');
            void innerEl.offsetHeight; // force the no-transition snap to apply before it's cleared
            innerEl.style.transition = '';
        }

        flipCardEl.classList.add(exitClass);
        window.setTimeout(then, 220);
    }

    window.MyFlashcardSets = { init, toggleHidden, deleteCard, dismissReport, openSet: openExistingSetEditor };
})();
