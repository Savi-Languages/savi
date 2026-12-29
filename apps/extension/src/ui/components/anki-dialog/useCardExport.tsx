import { useCallback, useState, useEffect, useRef } from 'react';
import { AnkiExportMode } from '@/lib';
import type { AnkiDialogProps } from './model';
import { useCardDraft } from './useCardDraft';

export function useCardExport(
    { open, disabled, onProceed, lastSelectedExportMode }: AnkiDialogProps,
    { buildExportParams, setCardSelectDialogOpen }: ReturnType<typeof useCardDraft>
) {
    const updateSpecificButtonRef = useRef<HTMLButtonElement | null>(null);
    const updateLastButtonRef = useRef<HTMLButtonElement | null>(null);
    const openInAnkiButtonRef = useRef<HTMLButtonElement | null>(null);
    const exportButtonRef = useRef<HTMLButtonElement | null>(null);
    const lastSelectedExportModeRef = useRef<AnkiExportMode>(undefined);
    lastSelectedExportModeRef.current = lastSelectedExportMode;
    const [focusedAction, setFocusedAction] = useState<AnkiExportMode>();

    const focusedButton = () => {
        const activeElement = document.activeElement;

        if (!activeElement) {
            return undefined;
        }

        for (const buttonRef of [exportButtonRef, openInAnkiButtonRef, updateLastButtonRef]) {
            if (buttonRef.current === activeElement) {
                return buttonRef.current;
            }
        }

        return undefined;
    };

    const focusOnPreferredAction = useCallback(() => {
        const preferredExportMode = lastSelectedExportModeRef.current;

        if (preferredExportMode === undefined) {
            return;
        }

        setFocusedAction(preferredExportMode);
    }, []);

    const handleActionBlur = useCallback(() => setFocusedAction(undefined), []);

    useEffect(() => {
        if (open && !disabled) {
            focusOnPreferredAction();
        }
    }, [open, disabled, focusOnPreferredAction]);

    const handleProceed = useCallback(
        async (mode: AnkiExportMode, noteIds?: number[]) => {
            if (mode === 'updateSpecific') {
                for (const noteId of noteIds ?? []) {
                    await onProceed(buildExportParams(mode, noteId));
                }
            } else {
                onProceed(buildExportParams(mode));
            }
        },
        [buildExportParams, onProceed]
    );

    const handleOpenInAnki = useCallback(() => handleProceed('gui'), [handleProceed]);
    const handleUpdateLastCard = useCallback(() => handleProceed('updateLast'), [handleProceed]);
    const handleUpdateSelectedCards = useCallback(
        async (noteIds: number[]) => {
            await handleProceed('updateSpecific', noteIds);
            setCardSelectDialogOpen(false);
        },
        [handleProceed]
    );
    const handleExport = useCallback(() => handleProceed('default'), [handleProceed]);

    useEffect(() => {
        const listener = (e: KeyboardEvent) => {
            if ((e.metaKey || e.altKey) && e.shiftKey) {
                if (e.key === 'Enter') {
                    const focused = focusedButton();
                    if (focused === undefined) {
                        focusOnPreferredAction();
                    } else {
                        focused?.click();
                    }
                }
            }
        };
        document.addEventListener('keydown', listener);
        return () => document.removeEventListener('keydown', listener);
    }, [focusOnPreferredAction]);

    const openCardSelectDialog = useCallback(() => setCardSelectDialogOpen(true), []);
    return {
        openCardSelectDialog,
        updateSpecificButtonRef,
        focusedAction,
        handleActionBlur,
        openInAnkiButtonRef,
        handleOpenInAnki,
        updateLastButtonRef,
        handleUpdateLastCard,
        exportButtonRef,
        handleExport,
        handleUpdateSelectedCards,
    };
}
