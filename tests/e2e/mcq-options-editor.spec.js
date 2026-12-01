// @ts-check
const { test, expect } = require('./fixtures/monocart');

const SCRIPT_PATH = 'public/common/scripts/mcq-options-editor.js';

/** @param {import('@playwright/test').Page} page */
async function loadHarness(page) {
    await page.setContent('<div id="mcq-options-list"></div>');
    await page.addScriptTag({ path: SCRIPT_PATH });
    await page.evaluate(() => {
        /** @type {any} */ (window).resetMcqOptions(document.getElementById('mcq-options-list'));
    });
}

test.describe('MCQ options editor', () => {
    test('is capped at 4 options (A-D), matching what assessment-scoring.js can grade', async ({ page }) => {
        await loadHarness(page);
        const container = page.locator('#mcq-options-list');

        // Starts at 1 (A) - 3 clicks reaches the 4-option cap (A-D).
        for (let i = 0; i < 3; i++) {
            await container.locator('.mcq-option-add').click();
        }

        await expect(container.locator('.mcq-option')).toHaveCount(4);
        await expect(container.locator('.mcq-option-add')).toBeDisabled();
        await expect(container.locator('.mcq-options-hint')).toHaveText('Maximum of 4 options');
        // Letters stop at D - confirms the cap, not just the row count.
        await expect(container.locator('.mcq-input').last()).toHaveAttribute('data-option', 'D');
    });

    test('Enter at the cap moves focus along instead of inserting a 5th row', async ({ page }) => {
        await loadHarness(page);
        const container = page.locator('#mcq-options-list');
        for (let i = 0; i < 3; i++) await container.locator('.mcq-option-add').click();
        await expect(container.locator('.mcq-option')).toHaveCount(4);

        await container.locator('.mcq-input[data-option="C"]').press('Enter');

        await expect(container.locator('.mcq-option')).toHaveCount(4);
        await expect(container.locator('.mcq-input[data-option="D"]')).toBeFocused();
    });

    test('the option row has no stray aria-label telling keyboard users to drag', async ({ page }) => {
        await loadHarness(page);
        // The move buttons (which already name the option) are the only
        // documented reorder affordance for anyone who can't/won't drag -
        // the row itself must not also claim "drag to reorder".
        const ariaLabel = await page.locator('.mcq-option').getAttribute('aria-label');
        expect(ariaLabel).toBeNull();
    });

    test('removing a row moves focus to the next option field, not the page', async ({ page }) => {
        await loadHarness(page);
        const container = page.locator('#mcq-options-list');
        for (let i = 0; i < 2; i++) await container.locator('.mcq-option-add').click();
        await expect(container.locator('.mcq-option')).toHaveCount(3);

        await container.locator('.mcq-input[data-option="A"]').fill('Alpha');
        await container.locator('.mcq-option').nth(0).locator('.mcq-option-remove').click();

        await expect(container.locator('.mcq-option')).toHaveCount(2);
        // What was option B (now re-lettered to A) should have taken focus.
        await expect(container.locator('.mcq-input[data-option="A"]')).toBeFocused();
    });

    test('removing the last row moves focus to the previous option field', async ({ page }) => {
        await loadHarness(page);
        const container = page.locator('#mcq-options-list');
        await container.locator('.mcq-option-add').click();
        await expect(container.locator('.mcq-option')).toHaveCount(2);

        await container.locator('.mcq-option').nth(1).locator('.mcq-option-remove').click();

        await expect(container.locator('.mcq-option')).toHaveCount(1);
        await expect(container.locator('.mcq-input[data-option="A"]')).toBeFocused();
    });

    test('moving a row to the top sends focus to the row\'s own "move down" button, not the page', async ({ page }) => {
        await loadHarness(page);
        const container = page.locator('#mcq-options-list');
        await container.locator('.mcq-option-add').click();
        await expect(container.locator('.mcq-option')).toHaveCount(2);

        // Moving option B up makes it A, now first - its own "move up"
        // button becomes disabled by that same move.
        await container.locator('.mcq-option').nth(1).locator('.mcq-option-move-btn[data-move="up"]').click();

        await expect(container.locator('.mcq-input').first()).toHaveAttribute('data-option', 'A');
        const movedRow = container.locator('.mcq-option').first();
        await expect(movedRow.locator('.mcq-option-move-btn[data-move="up"]')).toBeDisabled();
        await expect(movedRow.locator('.mcq-option-move-btn[data-move="down"]')).toBeFocused();
    });

    test('moving the last row down sends focus to the row\'s own "move up" button, not the page', async ({ page }) => {
        await loadHarness(page);
        const container = page.locator('#mcq-options-list');
        await container.locator('.mcq-option-add').click();
        await expect(container.locator('.mcq-option')).toHaveCount(2);

        await container.locator('.mcq-option').nth(0).locator('.mcq-option-move-btn[data-move="down"]').click();

        const movedRow = container.locator('.mcq-option').last();
        await expect(movedRow.locator('.mcq-option-move-btn[data-move="down"]')).toBeDisabled();
        await expect(movedRow.locator('.mcq-option-move-btn[data-move="up"]')).toBeFocused();
    });

    test('ensureMcqOptionCount grows but never shrinks, and resetMcqOptions collapses back to one', async ({ page }) => {
        await loadHarness(page);
        const container = page.locator('#mcq-options-list');

        await page.evaluate(() => {
            const el = document.getElementById('mcq-options-list');
            /** @type {any} */ (window).ensureMcqOptionCount(el, 3);
        });
        await expect(container.locator('.mcq-option')).toHaveCount(3);

        await page.evaluate(() => {
            const el = document.getElementById('mcq-options-list');
            /** @type {any} */ (window).ensureMcqOptionCount(el, 1);
        });
        await expect(container.locator('.mcq-option')).toHaveCount(3); // unchanged - grow-only

        await page.evaluate(() => {
            const el = document.getElementById('mcq-options-list');
            /** @type {any} */ (window).resetMcqOptions(el);
        });
        await expect(container.locator('.mcq-option')).toHaveCount(1);
        await expect(container.locator('.mcq-input')).toHaveValue('');
    });
});
