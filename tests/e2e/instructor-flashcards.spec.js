// @ts-check
const { test, expect } = require('./fixtures/monocart');

const SCRIPT_PATH = 'public/instructor/scripts/instructor-flashcards.js';
const ICONS_SCRIPT_PATH = 'public/common/scripts/icons.js';

/** @param {string} id @param {string} front */
function card(id, front) {
    return {
        cardId: id,
        front,
        back: `${front} answer`,
        source: { documentId: 'doc1', fileName: 'Lecture.pdf', chunkIndex: 0 }
    };
}

/** @param {import('@playwright/test').Page} page @param {any} initialDeck */
async function loadHarness(page, initialDeck) {
    await page.setContent(`
        <section class="flashcards-section" data-flashcard-unit="Unit 1">
            <span id="flashcard-status-unit-1">Not generated</span>
            <p id="flashcard-message-unit-1"></p>
            <div id="flashcard-editor-unit-1"></div>
        </section>
    `);
    await page.evaluate((/** @type {any} */ deck) => {
        const testWindow = /** @type {any} */ (window);
        testWindow.testFlashcardState = { deck, putBodies: [], notifications: [] };
        testWindow.getCurrentCourseId = async () => 'C1';
        testWindow.showNotification = (/** @type {string} */ message, /** @type {string} */ type) => {
            testWindow.testFlashcardState.notifications.push({ message, type });
        };
        testWindow.fetch = async (/** @type {any} */ url, /** @type {any} */ options = {}) => {
            const method = options.method || 'GET';
            const state = testWindow.testFlashcardState;
            if (method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        data: { units: [], decks: [state.deck] }
                    })
                };
            }
            if (method === 'PUT') {
                const body = JSON.parse(String(options.body || '{}'));
                state.putBodies.push(body);
                state.deck = { ...state.deck, hasDraft: true, draftCards: body.cards };
                return { ok: true, json: async () => ({ success: true, data: state.deck }) };
            }
            if (String(url).endsWith('/unpublish')) {
                state.deck = {
                    ...state.deck,
                    isPublished: false,
                    hasDraft: true,
                    draftCards: [...state.deck.publishedCards]
                };
                return { ok: true, json: async () => ({ success: true, data: state.deck }) };
            }
            if (String(url).endsWith('/publish')) {
                state.deck = {
                    ...state.deck,
                    isPublished: true,
                    hasDraft: false,
                    publishedVersion: state.deck.publishedVersion + 1,
                    publishedCards: [...state.deck.draftCards],
                    draftCards: []
                };
                return { ok: true, json: async () => ({ success: true, data: state.deck }) };
            }
            throw new Error(`Unexpected request: ${method} ${url}`);
        };
    }, initialDeck);
    // Real icons.js, not a stub - renderFlashcardEditorRow() uses Icons.trash
    // for the remove button, same as production load order.
    await page.addScriptTag({ path: ICONS_SCRIPT_PATH });
    await page.addScriptTag({ path: SCRIPT_PATH });
    await page.evaluate(() => /** @type {any} */ (window).loadFlashcardDecks());
}

test.describe('instructor flashcard editor', () => {
    test('removing a draft card persists immediately and survives a reload', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: true,
            isPublished: false,
            isStale: false,
            publishedVersion: 0,
            draftCards: [card('fc1', 'First card'), card('fc2', 'Second card')],
            publishedCards: []
        });

        await page.locator('.flashcard-remove-btn').first().click();
        await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).testFlashcardState.putBodies.length)).toBe(1);
        await expect(page.locator('.flashcard-editor-row')).toHaveCount(1);
        await expect(page.locator('.flashcard-front-input')).toHaveValue('Second card');

        await page.evaluate(() => /** @type {any} */ (window).loadFlashcardDecks());
        await expect(page.locator('.flashcard-editor-row')).toHaveCount(1);
        await expect(page.locator('.flashcard-front-input')).toHaveValue('Second card');
    });

    test('toggling Published off/on unpublishes then republishes the deck', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: false,
            isPublished: true,
            isStale: false,
            publishedVersion: 1,
            draftCards: [],
            publishedCards: [card('fc1', 'Published card')]
        });

        const toggle = page.locator('#flashcard-publish-unit-1');
        await expect(toggle).toBeChecked();

        // hasDraft=false and isPublished=true -> toggleFlashcardPublish() routes
        // this click to unpublish.
        await toggle.click();
        await expect(toggle).not.toBeChecked();
        await expect(page.locator('.flashcard-remove-btn')).toBeVisible();

        // Now hasDraft=true (unpublish recovers the deck as an editable draft)
        // and isPublished=false -> routes to publish.
        await toggle.click();
        await expect(toggle).toBeChecked();
        await expect(page.locator('#flashcard-status-unit-1')).toHaveText('Published v2');
    });

    test('toggling Published off in the "Draft changes" state unpublishes - it does not silently republish the draft', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: true,
            isPublished: true,
            isStale: false,
            publishedVersion: 1,
            draftCards: [card('fc1', 'Edited card')],
            publishedCards: [card('fc1-old', 'Original card')]
        });

        const toggle = page.locator('#flashcard-publish-unit-1');
        // Already published, so the toggle renders checked even though there's
        // an unsaved draft - the status badge ("Draft changes") carries that
        // nuance instead.
        await expect(toggle).toBeChecked();
        await expect(page.locator('#flashcard-status-unit-1')).toHaveText('Draft changes');

        // The switch does what it shows: unchecking it unpublishes, full
        // stop, regardless of the pending draft - it must not silently
        // republish that draft instead (what clicking this same checked
        // toggle used to do).
        await toggle.click();
        await expect(toggle).not.toBeChecked();
        await expect(page.locator('#flashcard-status-unit-1')).toHaveText('Draft');
        const state = await page.evaluate(() => /** @type {any} */ (window).testFlashcardState.deck);
        expect(state.isPublished).toBe(false);
        expect(state.publishedVersion).toBe(1); // unchanged - publish never ran
    });

    test('"Publish draft" republishes without needing to touch the toggle', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: true,
            isPublished: true,
            isStale: false,
            publishedVersion: 1,
            draftCards: [card('fc1', 'Edited card')],
            publishedCards: [card('fc1-old', 'Original card')]
        });

        const toggle = page.locator('#flashcard-publish-unit-1');
        await expect(toggle).toBeChecked();
        await expect(page.locator('#flashcard-status-unit-1')).toHaveText('Draft changes');

        await page.locator('#flashcard-publish-draft-unit-1').click();

        await expect(toggle).toBeChecked();
        await expect(page.locator('#flashcard-status-unit-1')).toHaveText('Published v2');
        const published = await page.evaluate(() => /** @type {any} */ (window).testFlashcardState.deck.publishedCards);
        expect(published).toHaveLength(1);
        expect(published[0].front).toBe('Edited card');
    });

    test('"Publish draft" is hidden once there is nothing pending to republish', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: false,
            isPublished: true,
            isStale: false,
            publishedVersion: 1,
            draftCards: [],
            publishedCards: [card('fc1', 'Published card')]
        });

        await expect(page.locator('#flashcard-publish-draft-unit-1')).toHaveCount(0);
    });

    test('dragging a card reorders it, renumbers headings, and persists the new order on save', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: true,
            isPublished: false,
            isStale: false,
            publishedVersion: 0,
            draftCards: [card('fc1', 'Card one'), card('fc2', 'Card two'), card('fc3', 'Card three')],
            publishedCards: []
        });

        const frontValues = () => page.evaluate(() =>
            Array.from(document.querySelectorAll('.flashcard-front-input')).map(el => (/** @type {HTMLTextAreaElement} */ (el)).value));

        expect(await frontValues()).toEqual(['Card one', 'Card two', 'Card three']);

        // Native HTML5 drag-and-drop doesn't reliably fire from raw mouse
        // down/move/up in Chromium headless - dispatch the DragEvents the
        // handlers actually listen for instead. Drags card 1 past card 3's
        // midpoint, which should drop it after card 3.
        await page.evaluate(() => {
            const rows = document.querySelectorAll('.flashcard-editor-row');
            const dragged = rows[0];
            const target = rows[2];
            const dt = new DataTransfer();
            const fire = (/** @type {Element} */ el, /** @type {string} */ type, /** @type {number} */ clientY) =>
                el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientY }));

            const targetRect = target.getBoundingClientRect();
            fire(dragged, 'dragstart', dragged.getBoundingClientRect().top + 5);
            fire(target, 'dragover', targetRect.bottom - 5); // past the midpoint -> drop after
            fire(target, 'drop', targetRect.bottom - 5);
            fire(dragged, 'dragend', targetRect.bottom - 5);
        });

        expect(await frontValues()).toEqual(['Card two', 'Card three', 'Card one']);
        await expect(page.locator('.flashcard-card-title')).toHaveText(['Card 1', 'Card 2', 'Card 3']);

        // The hidden "(Card N)" text on this row's own controls was baked in
        // as "(Card 1)" when it was first rendered - a reorder only moves
        // the row's DOM node, so without relabelFlashcardEditorRows()
        // rewriting it too, it would still say "(Card 1)" here at "Card 3".
        const movedRow = page.locator('.flashcard-editor-row[data-card-id="fc1"]');
        await expect(movedRow.locator('.flashcard-remove-btn')).toHaveAccessibleName(/Card 3/);
        await expect(movedRow.locator('.flashcard-remove-btn')).not.toHaveAccessibleName(/Card 1\)/);

        await page.getByRole('button', { name: 'Save Draft' }).click();
        await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).testFlashcardState.putBodies.length)).toBe(1);
        const savedOrder = await page.evaluate(() =>
            /** @type {any} */ (window).testFlashcardState.putBodies[0].cards.map((/** @type {any} */ c) => c.front));
        expect(savedOrder).toEqual(['Card two', 'Card three', 'Card one']);
    });

    test('recovers a deck left unpublished without a draft by the previous behavior', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: false,
            isPublished: false,
            isStale: false,
            publishedVersion: 1,
            draftCards: [],
            publishedCards: [card('fc1', 'Recoverable card')]
        });

        await expect(page.locator('#flashcard-status-unit-1')).toHaveText('Unpublished draft');
        await expect(page.locator('.flashcard-remove-btn')).toBeVisible();
        const toggle = page.locator('#flashcard-publish-unit-1');
        await expect(toggle).not.toBeChecked();
        await toggle.click();
        await expect(page.locator('#flashcard-status-unit-1')).toHaveText('Published v2');
    });
    test('a failed publish resets the toggle and keeps unsaved edits in the editor', async ({ page }) => {
        await loadHarness(page, {
            deckId: 'deck1',
            courseId: 'C1',
            lectureName: 'Unit 1',
            title: 'Unit 1 Flashcards',
            hasDraft: true,
            isPublished: false,
            isStale: false,
            publishedVersion: 0,
            draftCards: [card('fc1', 'First card')],
            publishedCards: []
        });
        // The server rejects the save that publishing runs first (a card
        // with no back), the same way the real route does.
        await page.evaluate(() => {
            const testWindow = /** @type {any} */ (window);
            const realFetch = testWindow.fetch;
            testWindow.fetch = async (/** @type {any} */ url, /** @type {any} */ options = {}) => {
                if ((options.method || 'GET') === 'PUT') {
                    return { ok: false, json: async () => ({ success: false, message: 'Every flashcard needs a front and back' }) };
                }
                return realFetch(url, options);
            };
        });

        await page.locator('.flashcard-add-btn').click();
        await expect(page.locator('.flashcard-editor-row')).toHaveCount(2);
        await page.locator('.flashcard-front-input').nth(1).fill('Half-typed card');

        const toggle = page.locator('#flashcard-publish-unit-1');
        await toggle.click();

        await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).testFlashcardState.notifications
            .some((/** @type {any} */ n) => n.type === 'error'))).toBe(true);
        await expect(toggle).not.toBeChecked();
        await expect(page.locator('.flashcard-editor-row')).toHaveCount(2);
        await expect(page.locator('.flashcard-front-input').nth(1)).toHaveValue('Half-typed card');
    });
});
