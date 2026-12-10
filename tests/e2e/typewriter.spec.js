// @ts-check
/**
 * Unit-style coverage for the two small, pure client-side utilities behind
 * the chat typing animation: public/common/scripts/typewriter.js
 * (typeOutText / getRevealedText) and chat-scroll-affordance.js. Both are
 * static files served without auth (see src/server.js's plain
 * express.static mount for /common), so this harness skips login entirely
 * and loads them directly against a minimal page.
 */

const { test, expect } = require('./fixtures/monocart');

/**
 * @typedef {Window & {
 *   typeOutText?: (element: Element, text: string, options?: any) => Promise<void>,
 *   getRevealedText?: (element: Element) => string,
 *   initChatScrollAffordance?: (container: Element, button: Element, focusTarget?: Element) => { isNearBottom: () => boolean },
 * }} HarnessWindow
 */

async function openHarness(page) {
    await page.route('**/__typewriter_harness', async (route) => {
        await route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html>
<html>
<body>
    <div id="chat-messages" style="height: 100px; overflow-y: auto;">
        <p id="target">placeholder</p>
        <div id="spacer" style="height: 500px;"></div>
    </div>
    <button id="scroll-btn" hidden>Scroll to bottom</button>
    <input id="focus-target" type="text">
    <script src="/common/scripts/typewriter.js"></script>
    <script src="/common/scripts/chat-scroll-affordance.js"></script>
</body>
</html>`,
        });
    });
    await page.goto('/__typewriter_harness');
    await page.waitForFunction(() => typeof (/** @type {any} */ (window)).typeOutText === 'function');
}

test.describe('typewriter.js', () => {
    test('reveals text word-by-word, then cleans up aria-hidden and the hidden sibling once done', async ({ page }) => {
        await page.clock.install();
        await openHarness(page);

        const donePromise = page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            const target = document.getElementById('target');
            return win.typeOutText(target, 'one two three', { wordDelayMs: 100 }).then(() => 'done');
        });

        // Mid-reveal: the element is hidden from AT, and a visually-hidden
        // sibling carries the full text so a screen reader hears it whole.
        await page.waitForFunction(() => document.getElementById('target')?.getAttribute('aria-hidden') === 'true');
        const midReveal = await page.evaluate(() => {
            const target = document.getElementById('target');
            const sibling = target?.nextElementSibling;
            return {
                visibleText: target?.textContent,
                ariaHidden: target?.getAttribute('aria-hidden'),
                siblingText: sibling?.classList.contains('visually-hidden') ? sibling.textContent : null,
            };
        });
        expect(midReveal.ariaHidden).toBe('true');
        expect(midReveal.siblingText).toBe('one two three');
        expect(midReveal.visibleText.length).toBeLessThan('one two three'.length);

        await page.clock.fastForward(1000);
        expect(await donePromise).toBe('done');

        // Done: the workaround is torn down so copy/find-in-page doesn't see
        // the answer twice, and the visible text is the complete answer.
        const final = await page.evaluate(() => {
            const target = document.getElementById('target');
            return {
                text: target?.textContent,
                ariaHidden: target?.getAttribute('aria-hidden'),
                hasSibling: !!target?.nextElementSibling?.classList.contains('visually-hidden'),
            };
        });
        expect(final.text).toBe('one two three');
        expect(final.ariaHidden).toBeNull();
        expect(final.hasSibling).toBe(false);
    });

    test('shows the full text immediately under prefers-reduced-motion, with no aria-hidden or hidden sibling', async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await openHarness(page);

        let stepCalls = 0;
        await page.exposeFunction('__onStep', () => { stepCalls += 1; });
        await page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            const target = document.getElementById('target');
            return win.typeOutText(target, 'one two three', {
                onStep: () => /** @type {any} */ (window).__onStep(),
            });
        });

        const result = await page.evaluate(() => {
            const target = document.getElementById('target');
            return {
                text: target?.textContent,
                ariaHidden: target?.getAttribute('aria-hidden'),
                hasSibling: !!target?.nextElementSibling?.classList.contains('visually-hidden'),
            };
        });
        expect(result.text).toBe('one two three');
        expect(result.ariaHidden).toBeNull();
        expect(result.hasSibling).toBe(false);
        expect(stepCalls).toBe(1);
    });

    test('stops cleanly without throwing when the element is removed mid-reveal', async ({ page }) => {
        await page.clock.install();
        await openHarness(page);

        const resultPromise = page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            const target = document.getElementById('target');
            return win.typeOutText(target, 'one two three four five', { wordDelayMs: 100 })
                .then(() => 'resolved')
                .catch((err) => `rejected: ${err.message}`);
        });

        await page.waitForFunction(() => document.getElementById('target')?.getAttribute('aria-hidden') === 'true');
        await page.evaluate(() => document.getElementById('target')?.remove());
        await page.clock.fastForward(1000);

        expect(await resultPromise).toBe('resolved');
    });

    test('an empty string resolves immediately with no tokens revealed', async ({ page }) => {
        await openHarness(page);
        const result = await page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            const target = document.getElementById('target');
            return win.typeOutText(target, '').then(() => target.textContent);
        });
        expect(result).toBe('');
    });
});

test.describe('getRevealedText', () => {
    test('prefers the hidden full-text sibling while a reveal is in progress', async ({ page }) => {
        await page.clock.install();
        await openHarness(page);

        const revealed = await page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            const target = document.getElementById('target');
            win.typeOutText(target, 'full answer text', { wordDelayMs: 10_000 });
            // Mid-reveal: the visible element only has whatever the first
            // synchronous step wrote, but getRevealedText should still
            // report the complete text via the hidden sibling.
            return win.getRevealedText(target);
        });
        expect(revealed).toBe('full answer text');
    });

    test('falls back to the element\'s own text when there is no hidden sibling', async ({ page }) => {
        await openHarness(page);
        const revealed = await page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            const target = document.getElementById('target');
            target.textContent = 'already complete';
            return win.getRevealedText(target);
        });
        expect(revealed).toBe('already complete');
    });

    test('returns an empty string for a null element instead of throwing', async ({ page }) => {
        await openHarness(page);
        const revealed = await page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            return win.getRevealedText(null);
        });
        expect(revealed).toBe('');
    });
});

test.describe('chat-scroll-affordance.js', () => {
    async function initAffordance(page) {
        await page.evaluate(() => {
            const win = /** @type {HarnessWindow} */ (window);
            const container = document.getElementById('chat-messages');
            const button = document.getElementById('scroll-btn');
            const focusTarget = document.getElementById('focus-target');
            /** @type {any} */ (window).__affordance = win.initChatScrollAffordance(container, button, focusTarget);
        });
    }

    test('shows the button once scrolled away from the bottom, hides it once back at the bottom', async ({ page }) => {
        await openHarness(page);
        await initAffordance(page);

        // The container starts scrolled to the top, away from the bottom.
        await page.waitForFunction(() => document.getElementById('scroll-btn').hidden === false);

        await page.evaluate(() => {
            const container = document.getElementById('chat-messages');
            container.scrollTop = container.scrollHeight;
            container.dispatchEvent(new Event('scroll'));
        });
        await page.waitForFunction(() => document.getElementById('scroll-btn').hidden === true);
    });

    test('clicking the button scrolls the container to the bottom and focuses the given focus target', async ({ page }) => {
        await openHarness(page);
        await initAffordance(page);
        await page.evaluate(() => { document.getElementById('scroll-btn').hidden = false; });

        await page.locator('#scroll-btn').click();

        await page.waitForFunction(() => {
            const container = document.getElementById('chat-messages');
            return container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
        });
        await expect(page.locator('#focus-target')).toBeFocused();
    });
});
