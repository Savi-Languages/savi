import type { HTMLAttributes } from 'react';
import { getAnnotationsHtml, type RenderedRichText } from '@/lib/subtitle-annotations';
import '@/features/subtitles/subtitle-presentation.css';

interface Props extends Omit<HTMLAttributes<HTMLElement>, 'children' | 'dangerouslySetInnerHTML'>, RenderedRichText {
    as?: 'span' | 'div';
    text: string;
}

export default function AnnotatedSubtitleText({
    as: Element = 'span',
    text,
    richText,
    richTextOnHover,
    ...props
}: Props) {
    return (
        <Element {...props} dangerouslySetInnerHTML={{ __html: getAnnotationsHtml(text, richText, richTextOnHover) }} />
    );
}

// Dragging to select a subtitle must not seek in either the player or statistics.
export function hasSubtitleSelection(row: HTMLElement) {
    const selection = row.ownerDocument.getSelection();
    return (
        selection?.type === 'Range' &&
        !selection.isCollapsed &&
        selection.anchorNode !== null &&
        row.contains(selection.anchorNode)
    );
}
