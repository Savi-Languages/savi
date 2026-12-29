import React from 'react';
import { DictionaryTrack } from '@/lib/settings';

export interface TrackEditorProps {
    selectedDictionary: DictionaryTrack;
    updateTrack: (patch: Partial<DictionaryTrack>) => void;
}

export type CacheSettingHelper = (
    fieldName: string,
    key: keyof DictionaryTrack,
    error?: React.ReactNode
) => React.ReactNode;
