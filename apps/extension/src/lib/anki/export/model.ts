export const ANKI_CARDS_INFO_BATCH_SIZE = 10;
export const ANKI_NOTES_INFO_BATCH_SIZE = 100;
export const ANKI_MOD_BATCH_SIZE = 10000;

export interface CreateModelParams {
    modelName: string;
    inOrderFields: string[];
    css: string;
    cardTemplates: { Front: string; Back: string }[];
}

export class DuplicateNoteError extends Error {
    constructor(message: string = 'duplicate') {
        super(message);
        this.name = 'DuplicateNoteError';
    }
}

// Optional fields are unused thus deleted to save memory
export interface CardInfo {
    answer?: string;
    question?: string;
    deckName: string;
    modelName: string;
    fieldOrder: number;
    fields: { [fieldName: string]: { value: string; order: number } };
    css?: string;
    cardId: number;
    interval: number;
    factor: number;
    note: number;
    ord: number;
    type: number;
    queue: number;
    due: number; // This cannot be used to get the due date because it's relative to the Anki db creation time which AnkiConnect doesn't expose
    reps: number;
    lapses: number;
    left: number;
    mod: number;
    nextReviews: [string, string, string, string];
    flags: number;
}

export interface NoteInfo {
    noteId: number;
    profile: string;
    modelName: string;
    tags: string[];
    fields: { [fieldName: string]: { value: string; order: number } };
    mod: number;
    cards: number[];
}
