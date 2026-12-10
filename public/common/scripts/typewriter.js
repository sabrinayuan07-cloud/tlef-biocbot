/**
 * Word-by-word text reveal for bot chat responses, so an answer looks typed
 * out instead of appearing all at once. No backend streaming exists on any
 * chat surface (each returns one complete JSON response) - this replays text
 * that has already fully arrived, purely as a visual effect. The underlying
 * message data/autosave always uses the full text immediately; only the
 * on-screen reveal is staggered.
 */
(function () {
    function typeOutText(element, text, options = {}) {
        const fullText = String(text == null ? '' : text);

        // Reduced motion: show the whole answer at once instead of animating it.
        const prefersReducedMotion = window.matchMedia
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (prefersReducedMotion) {
            element.textContent = fullText;
            if (typeof options.onStep === 'function') {
                options.onStep();
            }
            return Promise.resolve();
        }

        // #chat-messages is role="log" aria-live="polite", so typing the
        // answer in one word at a time would have a screen reader announce
        // it in fragments (or only part of it, if something interrupts).
        // Hide the animating element from assistive tech and announce the
        // full text once instead, via a visually-hidden sibling.
        element.setAttribute('aria-hidden', 'true');
        const srText = document.createElement('span');
        srText.className = 'visually-hidden';
        srText.textContent = fullText;
        element.insertAdjacentElement('afterend', srText);

        const wordDelayMs = options.wordDelayMs || 35;
        // Each token is a word plus its trailing whitespace (if any), not a
        // separate step per word and per space - splitting those out would
        // double the step count and the delay actually ends up timing
        // between word reveals, not between a word and the whitespace right
        // after it.
        const tokens = fullText.match(/\S+\s*|\s+/g) || [];
        element.textContent = '';

        return new Promise((resolve) => {
            let index = 0;
            function step() {
                // The element is removed outright (not hidden) when the chat
                // is cleared mid-answer - e.g. switching units or starting a
                // new chat. Stop rather than keep mutating a detached node
                // nobody can see until every token is exhausted.
                if (index >= tokens.length || !element.isConnected) {
                    // The reveal is done (or was cut short but the element is
                    // still on the page) - its own text is complete now, so
                    // drop the aria-hidden + hidden-sibling workaround.
                    // Leaving them in place would duplicate the answer for
                    // anyone selecting/copying it or using find-in-page.
                    if (element.isConnected) {
                        element.removeAttribute('aria-hidden');
                        srText.remove();
                    }
                    resolve();
                    return;
                }
                element.textContent += tokens[index];
                index++;
                if (typeof options.onStep === 'function') {
                    options.onStep();
                }
                setTimeout(step, wordDelayMs);
            }
            step();
        });
    }

    /**
     * The full text behind a message element that may still be mid-reveal:
     * typeOutText() keeps a hidden sibling with the complete answer right
     * next to the animating element (for screen readers, which would
     * otherwise hear it in fragments) - prefer that, since the visible
     * element's own text is only complete once the reveal finishes. Falls
     * back to the element's own text for messages typeOutText() was never
     * called on (history restores, system messages, reduced motion, where
     * the visible text is already complete from the start).
     * @param {Element} element
     * @returns {string}
     */
    function getRevealedText(element) {
        const sibling = element?.nextElementSibling;
        if (sibling && sibling.classList.contains('visually-hidden')) {
            return sibling.textContent || '';
        }
        return element ? (element.textContent || element.innerText || '') : '';
    }

    window.typeOutText = typeOutText;
    window.getRevealedText = getRevealedText;
})();
