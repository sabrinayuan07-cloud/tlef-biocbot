const { memoryDb } = require('../helpers/memory-db');
const StudentFlashcardMastery = require('../../../src/models/StudentFlashcardMastery');
const { buildPreviewUserId } = require('../../../src/services/previewSession');

describe('StudentFlashcardMastery', () => {
    test('marking a card upserts a studentId+setId document', async () => {
        const db = memoryDb({});
        const mastery = await StudentFlashcardMastery.markCard(db, {
            studentId: 's1',
            setId: 'set1',
            courseId: 'C1',
            cardId: 'card1',
            rating: 'known'
        });

        expect(mastery.cardMastery).toEqual({ card1: 'known' });
        expect(mastery.courseId).toBe('C1');

        const fetched = await StudentFlashcardMastery.getMastery(db, 's1', 'set1');
        expect(fetched.cardMastery).toEqual({ card1: 'known' });
    });

    test('a rating other than "known" is stored as "learning"', async () => {
        const db = memoryDb({});
        const mastery = await StudentFlashcardMastery.markCard(db, {
            studentId: 's1',
            setId: 'set1',
            courseId: 'C1',
            cardId: 'card1',
            rating: 'learning'
        });

        expect(mastery.cardMastery.card1).toBe('learning');
    });

    test('marking multiple cards in the same set accumulates into one document', async () => {
        const db = memoryDb({});
        await StudentFlashcardMastery.markCard(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', rating: 'known' });
        const mastery = await StudentFlashcardMastery.markCard(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card2', rating: 'learning' });

        expect(mastery.cardMastery).toEqual({ card1: 'known', card2: 'learning' });
    });

    test('re-marking a card overwrites its previous rating', async () => {
        const db = memoryDb({});
        await StudentFlashcardMastery.markCard(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', rating: 'learning' });
        const mastery = await StudentFlashcardMastery.markCard(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', rating: 'known' });

        expect(mastery.cardMastery).toEqual({ card1: 'known' });
    });

    test('mastery is scoped per student - one student marking a card does not affect another', async () => {
        const db = memoryDb({});
        await StudentFlashcardMastery.markCard(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', rating: 'known' });
        await StudentFlashcardMastery.markCard(db, { studentId: 's2', setId: 'set1', courseId: 'C1', cardId: 'card1', rating: 'learning' });

        const s1 = await StudentFlashcardMastery.getMastery(db, 's1', 'set1');
        const s2 = await StudentFlashcardMastery.getMastery(db, 's2', 'set1');
        expect(s1.cardMastery.card1).toBe('known');
        expect(s2.cardMastery.card1).toBe('learning');
    });

    test('getMastery returns null when the student has never practiced this set', async () => {
        const db = memoryDb({});
        const fetched = await StudentFlashcardMastery.getMastery(db, 'nobody', 'set1');
        expect(fetched).toBeNull();
    });

    test('a "View as Student" preview session never persists mastery', async () => {
        const db = memoryDb({});
        const previewId = buildPreviewUserId('real-instructor', 'C1');
        const result = await StudentFlashcardMastery.markCard(db, {
            studentId: previewId,
            setId: 'set1',
            courseId: 'C1',
            cardId: 'card1',
            rating: 'known'
        });

        expect(result).toEqual({ skipped: true, reason: 'preview' });
        const fetched = await StudentFlashcardMastery.getMastery(db, previewId, 'set1');
        expect(fetched).toBeNull();
    });

    test('deleteMasteryForSet removes every student\'s progress for that set only', async () => {
        const db = memoryDb({});
        await StudentFlashcardMastery.markCard(db, { studentId: 's1', setId: 'set1', courseId: 'C1', cardId: 'card1', rating: 'known' });
        await StudentFlashcardMastery.markCard(db, { studentId: 's2', setId: 'set1', courseId: 'C1', cardId: 'card1', rating: 'known' });
        await StudentFlashcardMastery.markCard(db, { studentId: 's1', setId: 'set2', courseId: 'C1', cardId: 'cardX', rating: 'known' });

        await StudentFlashcardMastery.deleteMasteryForSet(db, 'set1');

        expect(await StudentFlashcardMastery.getMastery(db, 's1', 'set1')).toBeNull();
        expect(await StudentFlashcardMastery.getMastery(db, 's2', 'set1')).toBeNull();
        expect(await StudentFlashcardMastery.getMastery(db, 's1', 'set2')).not.toBeNull();
    });
});
