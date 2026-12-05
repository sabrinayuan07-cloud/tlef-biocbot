// @ts-check
const { test, expect } = require('./fixtures/monocart');
const { storageStatePath } = require('./helpers/users');

const COURSE_ID = 'INSTRUCTOR-FLASHCARD-SETS-COURSE';

test.describe('instructor Student Flashcard Sets page (#696)', () => {
    test.use({ storageState: storageStatePath('instructor') });

    test.beforeEach(async ({ page }) => {
        await page.addInitScript((courseId) => {
            localStorage.setItem('selectedCourseId', courseId);
        }, COURSE_ID);
    });

    test('lists sets with real author identity even when anonymous to peers, and flags a card', async ({ page }) => {
        let setsListCalls = 0;
        await page.route('**/api/student-flashcard-sets/instructor?**', async route => {
            setsListCalls += 1;
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: [{
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1', 'Unit 2'],
                        authorId: 's1', authorName: 'Alice', isAnonymous: true,
                        cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [], openReportCount: 0 }]
                    }]
                })
            });
        });
        await page.route('**/api/student-flashcard-sets/instructor/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1', 'Unit 2'],
                        authorId: 's1', authorName: 'Alice', isAnonymous: true,
                        cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [], openReportCount: 0 }]
                    }
                })
            });
        });

        let flagPayload = null;
        await page.route('**/api/student-flashcard-sets/instructor/set1/cards/card1/flag', async route => {
            flagPayload = route.request().postDataJSON();
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    message: 'Card flagged and hidden from classmates',
                    data: { cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: false, flag: { status: 'pending', reason: 'incorrect' }, reports: [] }] }
                })
            });
        });

        await page.goto('/instructor/student-flashcard-sets');
        await expect(page.getByRole('heading', { name: 'Student Flashcard Sets' })).toBeVisible();
        await expect(page.getByText('By Alice')).toBeVisible(); // real identity, despite isAnonymous

        await page.locator('.sfs-set-card').first().click();
        await expect(page.getByText('Q1')).toBeVisible();

        await page.getByRole('button', { name: 'Flag as incorrect' }).click();
        await page.locator('#sfs-flag-reason').selectOption('incorrect');
        await page.locator('#sfs-flag-note').fill('Wrong answer');
        await page.getByRole('button', { name: 'Flag card' }).click();

        await expect.poll(() => flagPayload).toMatchObject({
            courseId: COURSE_ID,
            reason: 'incorrect',
            note: 'Wrong answer'
        });
        expect(setsListCalls).toBeGreaterThanOrEqual(1);
    });

    test('the refresh control is an icon-only circular button, and Cancel/Back use the shared feature styling', async ({ page }) => {
        let setsListCalls = 0;
        await page.route('**/api/student-flashcard-sets/instructor?**', async route => {
            setsListCalls += 1;
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: [{
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'],
                        authorId: 's1', authorName: 'Alice', isAnonymous: false,
                        cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [], openReportCount: 0 }]
                    }]
                })
            });
        });
        await page.route('**/api/student-flashcard-sets/instructor/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'],
                        authorId: 's1', authorName: 'Alice', isAnonymous: false,
                        cards: [{ cardId: 'card1', front: 'Q1', back: 'A1', visible: true, hiddenByAuthor: false, flag: null, reports: [], openReportCount: 0 }]
                    }
                })
            });
        });

        await page.goto('/instructor/student-flashcard-sets');
        await expect(page.getByRole('heading', { name: 'Student Flashcard Sets' })).toBeVisible();

        const refreshBtn = page.locator('#sfs-refresh');
        await expect(refreshBtn).toHaveAttribute('aria-label', 'Refresh');
        await expect(refreshBtn).not.toContainText('Refresh'); // icon-only, like the Super Chat history refresh control
        await expect(refreshBtn.locator('svg')).toBeVisible();
        const callsBeforeRefresh = setsListCalls;
        await refreshBtn.click();
        await expect.poll(() => setsListCalls).toBeGreaterThan(callsBeforeRefresh);

        await page.locator('.sfs-set-card').first().click();
        const backBtn = page.locator('#sfs-back-to-list');
        await expect(backBtn).toHaveText(/Back to all sets/);
        await expect(backBtn.locator('svg')).toBeVisible();
        await expect(backBtn).toHaveClass(/sfs-back-button/);

        await page.getByRole('button', { name: 'Flag as incorrect' }).click();
        const cancelBtn = page.locator('#sfs-flag-cancel');
        await expect(cancelBtn).toHaveClass(/sfs-cancel-button/);
        await cancelBtn.click();
        await expect(page.locator('#sfs-flag-modal')).not.toHaveClass(/show/);
    });

    test('approves a resubmitted card, making it visible again', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/instructor?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/student-flashcard-sets/instructor/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'], authorId: 's1', authorName: 'Alice', isAnonymous: false,
                        cards: [{
                            cardId: 'card1', front: 'Fixed Q', back: 'Fixed A', visible: false,
                            flag: { status: 'resubmitted', reason: 'incorrect', note: 'Wrong term' }, reports: [], openReportCount: 0
                        }]
                    }
                })
            });
        });

        let approvePayload = null;
        await page.route('**/api/student-flashcard-sets/instructor/set1/cards/card1/approve', async route => {
            approvePayload = route.request().postDataJSON();
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, message: 'Card approved and visible again', data: { cards: [] } }) });
        });

        await page.goto('/instructor/student-flashcard-sets?setId=set1');
        await page.evaluate(() => window.openSetDetail('set1'));
        await expect(page.getByText('Resubmitted - needs re-review')).toBeVisible();

        await page.getByRole('button', { name: 'Approve' }).click();
        await expect.poll(() => approvePayload).toMatchObject({ courseId: COURSE_ID });
    });

    test('shows a read-only peer-report badge without exposing it as an actionable instructor flag', async ({ page }) => {
        await page.route('**/api/student-flashcard-sets/instructor?**', async route => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
        });
        await page.route('**/api/student-flashcard-sets/instructor/set1?**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    data: {
                        setId: 'set1', title: 'Midterm 1', unitNames: ['Unit 1'], authorId: 's1', authorName: 'Alice', isAnonymous: false,
                        cards: [{
                            cardId: 'card1', front: 'Q1', back: 'A1', visible: true, flag: null,
                            reports: [{ reportId: 'r1', reason: 'typo', comment: '', reporterId: 's2', reporterName: 'Bob', status: 'open', resolution: null }],
                            openReportCount: 1
                        }]
                    }
                })
            });
        });

        await page.goto('/instructor/student-flashcard-sets?setId=set1');
        await page.evaluate(() => window.openSetDetail('set1'));
        await expect(page.getByText(/Reported 1x/)).toBeVisible();
        // The instructor can still flag independently of the peer report.
        await expect(page.getByRole('button', { name: 'Flag as incorrect' })).toBeVisible();
    });
});
