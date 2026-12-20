const { memoryDb } = require('../helpers/memory-db');
const StudentFlashcardFavorite = require('../../../src/models/StudentFlashcardFavorite');
const { buildPreviewUserId } = require('../../../src/services/previewSession');

describe('StudentFlashcardFavorite (#784)', () => {
    test('starring upserts a studentId+setId document and does not duplicate', async () => {
        const db = memoryDb({});
        await StudentFlashcardFavorite.setFavorite(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', favorited: true });
        const doc = await StudentFlashcardFavorite.setFavorite(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', favorited: true });

        expect(doc.cardIds).toEqual(['card1']);
        expect(doc.courseId).toBe('C1');
        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's1', 'set1')).toEqual(['card1']);
    });

    test('unstarring removes only that card', async () => {
        const db = memoryDb({});
        for (const cardId of ['card1', 'card2']) {
            await StudentFlashcardFavorite.setFavorite(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId, favorited: true });
        }
        await StudentFlashcardFavorite.setFavorite(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', favorited: false });

        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's1', 'set1')).toEqual(['card2']);
    });

    test('stars are per student', async () => {
        const db = memoryDb({});
        await StudentFlashcardFavorite.setFavorite(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', favorited: true });

        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's2', 'set1')).toEqual([]);
    });

    test('a preview (View as Student) session is never persisted', async () => {
        const db = memoryDb({});
        const previewId = buildPreviewUserId('i1', 'C1');
        const result = await StudentFlashcardFavorite.setFavorite(db, { studentId: previewId, setId: 'set1', courseId: 'C1', cardId: 'card1', favorited: true });

        expect(result).toEqual({ skipped: true, reason: 'preview' });
        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, previewId, 'set1')).toEqual([]);
    });

    test('removing a card drops it from every student; deleting a set drops all its stars', async () => {
        const db = memoryDb({});
        for (const studentId of ['s1', 's2']) {
            for (const cardId of ['card1', 'card2']) {
                await StudentFlashcardFavorite.setFavorite(db, { studentId, setId: 'set1', courseId: 'C1', cardId, favorited: true });
            }
        }
        await StudentFlashcardFavorite.setFavorite(db, { studentId: 's1', setId: 'set2', courseId: 'C1', cardId: 'card9', favorited: true });

        await StudentFlashcardFavorite.removeCardFromFavorites(db, 'set1', 'card1');
        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's1', 'set1')).toEqual(['card2']);
        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's2', 'set1')).toEqual(['card2']);

        await StudentFlashcardFavorite.deleteFavoritesForSet(db, 'set1');
        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's1', 'set1')).toEqual([]);
        expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's1', 'set2')).toEqual(['card9']);
    });
});
