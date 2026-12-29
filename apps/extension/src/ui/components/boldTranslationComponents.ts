import { createElement } from 'react';

export function boldTranslationComponents(labels: readonly string[]) {
    return labels.map((label, key) => createElement('b', { key }, label));
}
