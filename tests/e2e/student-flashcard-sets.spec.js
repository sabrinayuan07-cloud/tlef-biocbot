// @ts-check
const { test, expect } = require('./fixtures/monocart');
const { storageStatePath } = require('./helpers/users');

const COURSE_ID = 'FLASHCARD-SETS-UI-COURSE';

test.describe('student flashcard sets (#696)', () => {
    test.use({ storageState: storageStatePath('student') });

    test.beforeEach(async ({ page }) => {
        await page.addInitScript((courseId) => {
            localStorage.setItem('selectedCourseId', courseId);
        }, COURSE_ID);
        await page.route('**/api/quiz/status?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, enabled: false }) });
        });
        await page.route('**/api/flashcards/student?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
    });

    test('Class Sets: anonymous author shows as Anonymous, and a card can be reported', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: [{ setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1', 'Unit 2'], authorName: 'Anonymous', isOwn: false, cardCount: 1, createdAt: new Date().toISOString() }]
                })
            });
        });
        await page.route('**/api/student-flashcard-sets/student/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'Midterm 1', description: 'Covers chapters 1-5', unitNames: ['Unit 1', 'Unit 2'], authorName: 'Anonymous',
                        cards: [{ cardId: 'card1', front: 'What is glycolysis?', back: 'Breakdown of glucose.' }]
                    }
                })
            });
        });

        let reportPayload = null;
        await page.route('**/api/student-flashcard-sets/student/set1/cards/card1/report', async route => {
            reportPayload = route.request().postDataJSON();
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, message: 'Report sent to the card author' }) });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await expect(page.getByText('Midterm 1')).toBeVisible();
        await expect(page.getByText('By Anonymous')).toBeVisible();

        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText('What is glycolysis?')).toBeVisible();

        await page.locator('#class-set-report-btn').click();
        await expect(page.getByRole('heading', { name: 'Report this card' })).toBeVisible();
        await page.locator('input[name="report-card-reason"][value="confusing"]').check();
        await page.locator('#report-card-comment').fill('Hard to understand');
        await page.getByRole('button', { name: 'Submit' }).click();

        await expect.poll(() => reportPayload).toMatchObject({
            courseId: COURSE_ID,
            reason: 'confusing',
            comment: 'Hard to understand'
        });
    });

    test('Class Sets: Space flips the card, the report icon is always visible, and Next moves to the next card', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: [{ setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'], authorName: 'Alice', isOwn: false, cardCount: 2, createdAt: new Date().toISOString() }]
                })
            });
        });
        await page.route('**/api/student-flashcard-sets/student/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'], authorName: 'Alice',
                        cards: [
                            { cardId: 'card1', front: 'Card one front', back: 'Card one back' },
                            { cardId: 'card2', front: 'Card two front', back: 'Card two back' }
                        ]
                    }
                })
            });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText('Card one front')).toBeVisible();

        // No label text like "Front"/"Back" should be shown.
        await expect(page.locator('.sfs-flip-card-label')).toHaveCount(0);

        // The report flag icon is visible without hovering.
        await expect(page.locator('#class-set-report-btn')).toBeVisible();
        await expect(page.locator('#class-set-report-btn')).toHaveCSS('opacity', '1');

        // Space flips the card, even though focus is on the page body, not the card itself.
        await page.keyboard.press('Space');
        await expect(page.getByText('Card one back')).toBeVisible();

        // Next shuffles to the second card.
        await page.getByRole('button', { name: 'Next card' }).click();
        await page.waitForTimeout(400);
        await expect(page.getByText('Card two front')).toBeVisible();
        await expect(page.locator('#class-set-progress')).toHaveText('2/2');
    });

    /**
     * Mocks a 3-card Class Set plus its mastery endpoints (#785). Returns
     * the list of mastery PUTs the page sends, in order.
     * @param {import('@playwright/test').Page} page
     * @param {Record<string, string>} [savedMastery]
     */
    async function mockMasterySet(page, savedMastery = {}) {
        /** @type {{ cardId: string, rating: string }[]} */
        const marks = [];
        await page.route('**/api/student-flashcard-sets/student?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: [{ setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'], authorName: 'Alice', isOwn: false, cardCount: 3, createdAt: new Date().toISOString() }]
                })
            });
        });
        await page.route('**/api/student-flashcard-sets/student/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'], authorName: 'Alice',
                        cards: [
                            { cardId: 'card1', front: 'Card one front', back: 'Card one back' },
                            { cardId: 'card2', front: 'Card two front', back: 'Card two back' },
                            { cardId: 'card3', front: 'Card three front', back: 'Card three back' }
                        ]
                    }
                })
            });
        });
        const mastery = { ...savedMastery };
        await page.route('**/api/student-flashcard-sets/student/set1/mastery?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mastery }) });
        });
        await page.route(/\/api\/student-flashcard-sets\/student\/set1\/cards\/([^/]+)\/mastery$/, async route => {
            const cardId = /cards\/([^/]+)\/mastery/.exec(route.request().url())[1];
            const { rating } = route.request().postDataJSON();
            marks.push({ cardId, rating });
            mastery[cardId] = rating;
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mastery }) });
        });
        return marks;
    }

    test('Class Sets mastery (#785): with Practice off, arrow keys only navigate and nothing is marked', async ({ page }) => {
        const marks = await mockMasterySet(page);

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText('Card one front')).toBeVisible();

        await expect(page.locator('#class-set-practice-mode-toggle')).not.toBeChecked();
        await expect(page.getByRole('button', { name: 'Go back one card' })).toBeHidden();
        await expect(page.getByRole('button', { name: 'Mark as known' })).toHaveCount(0);

        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#class-set-progress')).toHaveText('2/3');
        await page.keyboard.press('ArrowLeft');
        await expect(page.locator('#class-set-progress')).toHaveText('1/3');
        expect(marks).toEqual([]);
    });

    test('Class Sets mastery (#785): Right/Left mark and advance, then relearn only the still-learning cards', async ({ page }) => {
        const marks = await mockMasterySet(page);

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText('Card one front')).toBeVisible();

        // Turning Practice on swaps what the controls show, never where they
        // are: the Prev/Next pill, the counter and the toggle stay put.
        const positions = () => page.evaluate(() => ['.sfs-flip-controls', '#class-set-progress', '#class-set-prev', '#class-set-next', '.sfs-practice-toggle', '#class-set-shuffle', '#class-set-flip-card']
            .map(sel => { const r = document.querySelector('#class-set-study ' + sel).getBoundingClientRect(); return [sel, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }));
        const before = await positions();
        await page.locator('label.sfs-practice-toggle:has(#class-set-practice-mode-toggle)').click();
        await expect(page.locator('#class-set-practice-mode-toggle')).toBeChecked();
        expect(await positions()).toEqual(before);
        // Prev/Next are now the red X / green check; the back arrow appears.
        await expect(page.getByRole('button', { name: 'Mark as known' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Mark as still learning' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Go back one card' })).toBeVisible();
        // First card: nothing to go back to, and it looks it.
        await expect(page.getByRole('button', { name: 'Go back one card' })).toBeDisabled();
        await expect(page.getByRole('button', { name: 'Go back one card' })).toHaveCSS('opacity', '0.35');
        // Space on the focused toggle still toggles it (off, then back on)
        // rather than flipping the card.
        await page.locator('#class-set-practice-mode-toggle').focus();
        await page.keyboard.press('Space');
        await expect(page.locator('#class-set-practice-mode-toggle')).not.toBeChecked();
        await page.keyboard.press('Space');
        await expect(page.locator('#class-set-practice-mode-toggle')).toBeChecked();
        // Focus is still on the toggle here: the arrows must mark anyway.

        // Right = "Know it": the card slides off to the right, then advances.
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#class-set-flip-card')).toHaveClass(/sfs-card-exit-prev/);
        await expect(page.locator('#class-set-progress')).toHaveText('2/3');
        await expect(page.getByRole('button', { name: 'Go back one card' })).toBeEnabled();
        // Left = "Still learning": it slides off to the left.
        await page.keyboard.press('ArrowLeft');
        await expect(page.locator('#class-set-flip-card')).toHaveClass(/sfs-card-exit-next/);
        await expect(page.locator('#class-set-progress')).toHaveText('3/3');

        // The back arrow goes back one card without sending a mark.
        await page.getByRole('button', { name: 'Go back one card' }).click();
        await expect(page.locator('#class-set-progress')).toHaveText('2/3');
        expect(marks).toEqual([
            { cardId: 'card1', rating: 'known' },
            { cardId: 'card2', rating: 'learning' }
        ]);
        // The on-screen red X marks too (card two again), then advances.
        await page.getByRole('button', { name: 'Mark as still learning' }).click();
        await expect(page.locator('#class-set-progress')).toHaveText('3/3');

        // The green check marks the last card; it slides to the back of the
        // deck before the completion screen appears.
        await page.getByRole('button', { name: 'Mark as known' }).click();
        await expect(page.locator('#class-set-flip-card')).toHaveClass(/sfs-card-exit-prev/);
        await expect(page.locator('#class-set-complete')).toBeHidden();
        await expect(page.locator('#class-set-complete')).toBeVisible();
        await expect(page.locator('#class-set-complete-known-count')).toHaveText('2');
        await expect(page.locator('#class-set-complete-learning-count')).toHaveText('1');
        expect(marks).toHaveLength(4);
        expect(marks[2]).toEqual({ cardId: 'card2', rating: 'learning' });

        // Repractice only the card marked "Still learning".
        await page.getByRole('button', { name: 'Practice still-learning cards' }).click();
        await expect(page.locator('#class-set-complete')).toBeHidden();
        await expect(page.locator('#class-set-progress')).toHaveText('1/1');
        await expect(page.getByText('Card two front')).toBeVisible();

        // Knowing it now finishes with nothing left to relearn.
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#class-set-complete')).toBeVisible();
        await expect(page.locator('#class-set-complete-known-count')).toHaveText('1');
        await expect(page.locator('#class-set-complete-learning-count')).toHaveText('0');
        await expect(page.getByRole('button', { name: 'Practice still-learning cards' })).toBeHidden();
        expect(marks.at(-1)).toEqual({ cardId: 'card2', rating: 'known' });
    });

    test('Class Sets mastery (#785): marks saved in an earlier session show in the progress tally', async ({ page }) => {
        await mockMasterySet(page, { card1: 'known', card3: 'learning' });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText('Card one front')).toBeVisible();

        await page.locator('label.sfs-practice-toggle:has(#class-set-practice-mode-toggle)').click();
        await page.getByRole('button', { name: 'View progress' }).click();
        await expect(page.locator('#class-set-progress-known')).toHaveText('1');
        await expect(page.locator('#class-set-progress-learning')).toHaveText('1');
        await expect(page.locator('#class-set-progress-left')).toHaveText('1');
    });

    /**
     * Mocks the favorites endpoints for set1 (#784). Returns the PUT
     * payloads the page sends, in order.
     * @param {import('@playwright/test').Page} page
     * @param {string[]} [savedCardIds]
     */
    async function mockFavorites(page, savedCardIds = []) {
        /** @type {{ cardId: string, favorited: boolean }[]} */
        const puts = [];
        const starred = new Set(savedCardIds);
        await page.route('**/api/student-flashcard-sets/student/set1/favorites?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { cardIds: [...starred] } }) });
        });
        await page.route(/\/api\/student-flashcard-sets\/student\/set1\/cards\/([^/]+)\/favorite$/, async route => {
            const cardId = /cards\/([^/]+)\/favorite/.exec(route.request().url())[1];
            const { favorited } = route.request().postDataJSON();
            puts.push({ cardId, favorited });
            if (favorited) starred.add(cardId); else starred.delete(cardId);
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { cardIds: [...starred] } }) });
        });
        return puts;
    }

    test('Class Sets stars (#784): the star sits after read-aloud, toggles, and reflects saved stars per card', async ({ page }) => {
        await mockMasterySet(page);
        const puts = await mockFavorites(page, ['card2']);

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText('Card one front')).toBeVisible();

        // Order in the card's top-right row: read-aloud, then star.
        const ids = await page.locator('#class-set-study .sfs-card-top-actions [role="button"]').evaluateAll(els => els.map(el => el.id));
        expect(ids).toEqual(['class-set-speak-btn', 'class-set-star-btn']);

        const star = page.getByRole('button', { name: 'Star this card' });
        await expect(star).toHaveAttribute('aria-pressed', 'false');
        await star.click();
        await expect(star).toHaveAttribute('aria-pressed', 'true');
        await expect(star).toHaveClass(/is-starred/);

        // Card two was starred in an earlier session.
        await page.getByRole('button', { name: 'Next card' }).click();
        await expect(page.getByText('Card two front')).toBeVisible();
        await expect(star).toHaveAttribute('aria-pressed', 'true');

        // Keyboard: Enter unstars it without flipping the card.
        await star.focus();
        await page.keyboard.press('Enter');
        await expect(star).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator('#class-set-flip-card')).not.toHaveClass(/is-flipped/);

        expect(puts).toEqual([
            { cardId: 'card1', favorited: true },
            { cardId: 'card2', favorited: false }
        ]);
    });

    test('Class Sets stars (#784): "Starred cards only" narrows study to the starred cards', async ({ page }) => {
        await mockMasterySet(page);
        await mockFavorites(page, ['card1', 'card3']);

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await page.locator('.sfs-set-card').first().click();
        await expect(page.locator('#class-set-progress')).toHaveText('1/3');
        await expect(page.getByRole('button', { name: 'Star this card' })).toHaveAttribute('aria-pressed', 'true');

        await page.getByRole('button', { name: 'Settings' }).click();
        const starredOnly = page.getByRole('menuitemcheckbox', { name: 'Starred cards only' });
        await expect(starredOnly).toHaveAttribute('aria-checked', 'false');
        await starredOnly.click();

        await expect(page.locator('#class-set-progress')).toHaveText('1/2');
        await expect(page.getByText('Card one front')).toBeVisible();
        await page.getByRole('button', { name: 'Next card' }).click();
        await expect(page.getByText('Card three front')).toBeVisible();
        await expect(page.locator('#class-set-progress')).toHaveText('2/2');

        await page.getByRole('button', { name: 'Settings' }).click();
        await expect(starredOnly).toHaveAttribute('aria-checked', 'true');
        await starredOnly.click();
        await expect(page.locator('#class-set-progress')).toHaveText('1/3');
    });

    test('Class Sets stars (#784): "Starred cards only" with nothing starred explains instead of emptying the deck', async ({ page }) => {
        await mockMasterySet(page);
        await mockFavorites(page);

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'Class Sets' }).click();
        await page.locator('.sfs-set-card').first().click();
        await expect(page.locator('#class-set-progress')).toHaveText('1/3');

        await page.getByRole('button', { name: 'Settings' }).click();
        await page.getByRole('menuitemcheckbox', { name: 'Starred cards only' }).click();
        await expect(page.locator('.notification')).toContainText('Star a card first');
        await expect(page.locator('#class-set-progress')).toHaveText('1/3');
    });

    test('My Sets: create a set spanning multiple units', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/courses/' + COURSE_ID, async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: { lectures: [{ name: 'Unit 1', displayName: 'Unit 1', isPublished: true }, { name: 'Unit 2', displayName: 'Unit 2', isPublished: true }] }
                })
            });
        });

        let createPayload = null;
        await page.route('**/api/student-flashcard-sets/student', async route => {
            if (route.request().method() !== 'POST') return route.continue();
            createPayload = route.request().postDataJSON();
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, message: 'Flashcard set created', data: {} }) });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.getByRole('button', { name: '+ New set' }).click();

        await page.locator('#my-set-title').fill('Midterm 1');
        await page.locator('#my-set-description').fill('Covers chapters 1-5');
        await page.locator('#my-set-unit-dropdown-toggle').click();
        await page.locator('.my-set-unit-picker input[value="Unit 1"]').check();
        await page.locator('.my-set-unit-picker input[value="Unit 2"]').check();
        await page.locator('.my-set-card-row .my-set-card-front').fill('Q1');
        await page.locator('.my-set-card-row .my-set-card-back').fill('A1');
        await page.getByRole('button', { name: 'Create', exact: true }).click();

        await expect.poll(() => createPayload).toMatchObject({
            courseId: COURSE_ID,
            title: 'Midterm 1',
            description: 'Covers chapters 1-5',
            unitNames: ['Unit 1', 'Unit 2'],
            cards: [{ front: 'Q1', back: 'A1' }]
        });
    });

    test('My Sets: the "pick a unit"/"add a card" validation toasts auto-dismiss instead of sitting on screen', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/courses/' + COURSE_ID, async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { lectures: [{ name: 'Unit 1', displayName: 'Unit 1', isPublished: true }] } })
            });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.getByRole('button', { name: '+ New set' }).click();

        // No unit picked yet - the resulting toast has no Dismiss button (it's
        // not an 'error'/'warning' toast) and clears itself on its own.
        await page.getByRole('button', { name: 'Create', exact: true }).click();
        const toast = page.locator('.notification', { hasText: 'Pick at least one unit this set covers' });
        await expect(toast).toBeVisible();
        await expect(toast.locator('.notification-close')).toHaveCount(0);
        await expect(toast).toBeHidden({ timeout: 6000 });
    });

    test('My Sets: a flagged card shows the instructor\'s note, and editing it autosaves on blur with a toast', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: [{
                        setId: 'set1', title: 'My Set', unitNames: ['Unit 1'], isAnonymous: false,
                        cards: [{
                            cardId: 'card1', front: 'Wrong term', back: 'Wrong def', visible: false, hiddenByAuthor: false,
                            flag: { status: 'pending', reason: 'incorrect', note: 'Fix the enzyme name' }, reports: []
                        }]
                    }]
                })
            });
        });
        await page.route('**/api/student-flashcard-sets/student/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'My Set', unitNames: ['Unit 1'], isAnonymous: false,
                        cards: [{
                            cardId: 'card1', front: 'Wrong term', back: 'Wrong def', visible: false, hiddenByAuthor: false,
                            flag: { status: 'pending', reason: 'incorrect', note: 'Fix the enzyme name' }, reports: []
                        }]
                    }
                })
            });
        });

        let savedCard = null;
        await page.route('**/api/student-flashcard-sets/student/set1/cards/card1', async route => {
            if (route.request().method() !== 'PUT') return route.continue();
            savedCard = route.request().postDataJSON();
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, message: 'Card updated', data: { cards: [{ cardId: 'card1', front: 'Correct term', back: 'Wrong def', flag: { status: 'resubmitted' }, reports: [] }] } }) });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await expect(page.locator('.sfs-set-card-title')).toHaveText('My Set');

        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText(/flagged this card/)).toBeVisible();
        await expect(page.getByText(/Fix the enzyme name/)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Save card' })).toHaveCount(0);

        await page.locator('.my-set-card-front').fill('Correct term');
        await page.locator('.my-set-card-front').blur();

        await expect.poll(() => savedCard).toMatchObject({ courseId: COURSE_ID, front: 'Correct term' });
        await expect(page.locator('.notification-message', { hasText: 'My Set, saved' })).toBeVisible();
    });

    test('My Sets: editing an existing set has no Save button, and the back arrow leaves without a discard prompt', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: [{ setId: 'set1', title: 'My Set', unitNames: ['Unit 1'], isAnonymous: false, cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [] }] }] })
            });
        });
        await page.route('**/api/student-flashcard-sets/student/set1?**', async route => {
            if (route.request().method() === 'PUT') {
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
            }
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { setId: 'set1', title: 'My Set', unitNames: ['Unit 1'], isAnonymous: false, cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [] }] } })
            });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.locator('.sfs-set-card').first().click();

        await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeHidden();
        await expect(page.getByRole('button', { name: /Delete set/ })).toBeVisible();

        let dialogFired = false;
        page.once('dialog', async () => { dialogFired = true; });
        await page.locator('#my-set-title').fill('Changed but autosaved');
        await page.locator('#my-set-editor-back').click();
        await page.waitForTimeout(200);
        expect(dialogFired).toBe(false);
        await expect(page.locator('#my-sets-list')).toBeVisible();
    });

    test('My Sets: the set description lives under the title and autosaves on blur', async ({ page }) => {
        await page.route('**/api/courses/' + COURSE_ID, async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { lectures: [{ name: 'Unit 1', displayName: 'Unit 1', isPublished: true }] } })
            });
        });
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: [{ setId: 'set1', title: 'My Set', description: 'Old description', unitNames: ['Unit 1'], isAnonymous: false, cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [] }] }] })
            });
        });
        let savedMetaPayload = null;
        await page.route('**/api/student-flashcard-sets/student/set1*', async route => {
            if (route.request().method() === 'PUT') {
                savedMetaPayload = route.request().postDataJSON();
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
            }
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { setId: 'set1', title: 'My Set', description: 'Old description', unitNames: ['Unit 1'], isAnonymous: false, cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [] }] } })
            });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.locator('.sfs-set-card').first().click();

        await expect(page.locator('#my-set-description')).toHaveValue('Old description');

        await page.locator('#my-set-description').fill('New, better description');
        await page.locator('#my-set-description').blur();

        await expect.poll(() => savedMetaPayload).toMatchObject({ courseId: COURSE_ID, description: 'New, better description' });
        await expect(page.locator('.notification-message', { hasText: 'My Set, saved' })).toBeVisible();
    });

    test('My Sets: the access popup can mark a new set private and anonymous before creating it', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/courses/' + COURSE_ID, async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { lectures: [{ name: 'Unit 1', displayName: 'Unit 1', isPublished: true }] } })
            });
        });

        let createPayload = null;
        await page.route('**/api/student-flashcard-sets/student', async route => {
            if (route.request().method() !== 'POST') return route.continue();
            createPayload = route.request().postDataJSON();
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, message: 'Flashcard set created', data: {} }) });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.getByRole('button', { name: '+ New set' }).click();

        await page.locator('#my-set-title').fill('Private Set');
        await page.locator('#my-set-unit-dropdown-toggle').click();
        await page.locator('.my-set-unit-picker input[value="Unit 1"]').check();
        await page.locator('.my-set-card-row .my-set-card-front').fill('Q1');
        await page.locator('.my-set-card-row .my-set-card-back').fill('A1');

        await page.locator('#my-set-access-pill').click();
        await expect(page.getByRole('heading', { name: 'Manage access' })).toBeVisible();
        await page.locator('input[name="sfs-access-visibility"][value="private"]').check();
        await page.locator('#sfs-access-anonymous').check();
        await page.getByRole('button', { name: 'Save' }).click();
        await expect(page.locator('#my-set-access-pill-label')).toHaveText('Visibility: Private');

        await page.getByRole('button', { name: 'Create', exact: true }).click();

        await expect.poll(() => createPayload).toMatchObject({
            courseId: COURSE_ID,
            title: 'Private Set',
            isPrivate: true,
            isAnonymous: true
        });
    });

    test('My Sets: Create and practice launches a flip-card practice view for the new set', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/courses/' + COURSE_ID, async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { lectures: [{ name: 'Unit 1', displayName: 'Unit 1', isPublished: true }] } })
            });
        });
        await page.route('**/api/student-flashcard-sets/student', async route => {
            if (route.request().method() !== 'POST') return route.continue();
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    message: 'Flashcard set created',
                    data: {
                        setId: 'set1', title: 'Practice Set',
                        cards: [{ cardId: 'c1', front: 'Front A', back: 'Back A', visible: true, hiddenByAuthor: false }]
                    }
                })
            });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.getByRole('button', { name: '+ New set' }).click();

        await page.locator('#my-set-title').fill('Practice Set');
        await page.locator('#my-set-unit-dropdown-toggle').click();
        await page.locator('.my-set-unit-picker input[value="Unit 1"]').check();
        await page.locator('.my-set-card-row .my-set-card-front').fill('Front A');
        await page.locator('.my-set-card-row .my-set-card-back').fill('Back A');
        await page.getByRole('button', { name: 'Create and practice' }).click();

        await expect(page.getByText('Front A')).toBeVisible();
        await page.locator('#my-set-practice-flip-card').click();
        await expect(page.getByText('Back A')).toBeVisible();
    });

    test('My Sets stars (#784): edit, read-aloud, star in that order, and starring your own card saves', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/courses/' + COURSE_ID, async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { lectures: [{ name: 'Unit 1', displayName: 'Unit 1', isPublished: true }] } })
            });
        });
        await page.route('**/api/student-flashcard-sets/student', async route => {
            if (route.request().method() !== 'POST') return route.continue();
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    message: 'Flashcard set created',
                    data: {
                        setId: 'set1', title: 'Practice Set',
                        cards: [{ cardId: 'c1', front: 'Front A', back: 'Back A', visible: true, hiddenByAuthor: false }]
                    }
                })
            });
        });
        await page.route('**/api/student-flashcard-sets/student/set1/mastery?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
        });
        const puts = await mockFavorites(page);

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.getByRole('button', { name: '+ New set' }).click();
        await page.locator('#my-set-title').fill('Practice Set');
        await page.locator('#my-set-unit-dropdown-toggle').click();
        await page.locator('.my-set-unit-picker input[value="Unit 1"]').check();
        await page.locator('.my-set-card-row .my-set-card-front').fill('Front A');
        await page.locator('.my-set-card-row .my-set-card-back').fill('Back A');
        await page.getByRole('button', { name: 'Create and practice' }).click();
        await expect(page.getByText('Front A')).toBeVisible();

        const ids = await page.locator('#my-set-practice .sfs-card-top-actions [role="button"]').evaluateAll(els => els.map(el => el.id));
        expect(ids).toEqual(['my-set-practice-edit-btn', 'my-set-practice-speak-btn', 'my-set-practice-star-btn']);

        const star = page.locator('#my-set-practice-star-btn');
        await expect(star).toHaveAccessibleName('Star this card');
        await star.click();
        await expect(star).toHaveAttribute('aria-pressed', 'true');
        expect(puts).toEqual([{ cardId: 'c1', favorited: true }]);
    });

    test('My Sets: "+ New set" is hidden while editing, and Cancel confirms before discarding unsaved changes', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/student/mine?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/courses/' + COURSE_ID, async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { lectures: [{ name: 'Unit 1', displayName: 'Unit 1', isPublished: true }] } })
            });
        });

        await page.goto('/student/flashcards');
        await page.getByRole('tab', { name: 'My Sets' }).click();
        await page.getByRole('button', { name: '+ New set' }).click();
        await expect(page.getByRole('button', { name: '+ New set' })).toBeHidden();

        await page.locator('#my-set-title').fill('Unsaved title');

        let dialogMessage = null;
        page.once('dialog', async (dialog) => {
            dialogMessage = dialog.message();
            await dialog.dismiss();
        });
        await page.locator('#my-set-cancel').click();
        await expect.poll(() => dialogMessage).toMatch(/discard/i);
        await expect(page.locator('#my-set-editor')).toBeVisible(); // dismissed, so still editing

        page.once('dialog', async (dialog) => { await dialog.accept(); });
        await page.locator('#my-set-cancel').click();
        await expect(page.getByRole('button', { name: '+ New set' })).toBeVisible();
    });
});
