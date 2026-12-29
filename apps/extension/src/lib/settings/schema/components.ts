export const keyBindSchema = {
    id: '/KeyBind',
    type: 'object',
    properties: {
        keys: {
            type: 'string',
        },
    },
    required: ['keys'],
};
export const ankiFieldSchema = {
    id: '/AnkiField',
    type: 'object',
    properties: {
        order: {
            type: 'number',
        },
        display: {
            type: 'boolean',
        },
    },
    required: ['order', 'display'],
};
export const dictionaryTrackSchema = {
    id: '/DictionaryTrack',
    type: 'object',
    properties: {
        dictionaryColorizeSubtitles: {
            type: 'boolean',
        },
        dictionaryAutoGenerateStatistics: {
            type: 'boolean',
        },
        dictionaryColorizeOnHoverOnly: {
            type: 'boolean',
        },
        dictionaryHighlightOnHover: {
            type: 'boolean',
        },
        dictionaryTokenMatchStrategy: {
            type: 'string',
        },
        dictionaryMatchAcrossScripts: {
            type: 'boolean',
        },
        dictionaryTokenMatchStrategyPriority: {
            type: 'string',
        },
        dictionaryYomitanUrl: {
            type: 'string',
        },
        dictionaryYomitanParser: {
            type: 'string',
        },
        dictionaryYomitanScanLength: {
            type: 'number',
        },
        dictionaryTokenReadingAnnotation: {
            type: 'string',
        },
        dictionaryDisplayIgnoredTokenReadings: {
            type: 'boolean',
        },
        dictionaryTokenFrequencyAnnotation: {
            type: 'string',
        },
        dictionaryAnkiDecks: {
            type: 'array',
            items: {
                type: 'string',
            },
        },
        dictionaryAnkiWordFields: {
            type: 'array',
            items: {
                type: 'string',
            },
        },
        dictionaryAnkiSentenceFields: {
            type: 'array',
            items: {
                type: 'string',
            },
        },
        dictionaryAnkiSentenceTokenMatchStrategy: {
            type: 'string',
        },
        dictionaryAnkiMatureCutoff: {
            type: 'number',
        },
        dictionaryAnkiTreatSuspended: {
            type: ['string', 'number'],
        },
        dictionaryWaniKaniApiToken: {
            type: 'string',
        },
        dictionaryTokenStyling: {
            type: 'string',
        },
        dictionaryTokenStylingThickness: {
            type: 'number',
        },
        dictionaryColorizeFullyKnownTokens: {
            type: 'boolean',
        },
        dictionaryTokenStatusColors: {
            type: 'array',
            items: {
                type: 'string',
            },
        },
        dictionaryTokenStatusConfig: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    display: { type: 'boolean' },
                    color: { type: 'string' },
                    alpha: { type: 'string' },
                },
                required: ['display', 'color', 'alpha'],
            },
        },
        dictionaryTokenAnnotationConfig: {
            type: 'object',
            properties: {
                colorizeEnabled: {
                    type: 'boolean',
                },
                video: {
                    type: 'object',
                    properties: {
                        color: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                        reading: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                        frequency: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                        pitchAccent: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                    },
                    required: ['color', 'reading', 'frequency', 'pitchAccent'],
                },
                subtitlePlayer: {
                    type: 'object',
                    properties: {
                        color: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                        reading: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                        frequency: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                        pitchAccent: {
                            type: 'object',
                            properties: { onHoverEnabled: { type: 'boolean' }, size: { type: 'number' } },
                            required: ['onHoverEnabled', 'size'],
                        },
                    },
                    required: ['color', 'reading', 'frequency', 'pitchAccent'],
                },
                onStatuses: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            reading: { type: 'boolean' },
                            frequency: { type: 'boolean' },
                            pitchAccent: { type: 'boolean' },
                        },
                        required: ['reading', 'frequency', 'pitchAccent'],
                    },
                },
                onStates: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            reading: { type: 'boolean' },
                            frequency: { type: 'boolean' },
                            pitchAccent: { type: 'boolean' },
                        },
                        required: ['reading', 'frequency', 'pitchAccent'],
                    },
                },
            },
            required: ['colorizeEnabled', 'video', 'subtitlePlayer', 'onStatuses', 'onStates'],
        },
    },
    required: [
        'dictionaryColorizeSubtitles',
        'dictionaryColorizeOnHoverOnly',
        'dictionaryHighlightOnHover',
        'dictionaryTokenMatchStrategy',
        'dictionaryTokenMatchStrategyPriority',
        'dictionaryYomitanUrl',
        'dictionaryYomitanScanLength',
        'dictionaryTokenReadingAnnotation',
        'dictionaryDisplayIgnoredTokenReadings',
        'dictionaryTokenFrequencyAnnotation',
        'dictionaryAnkiDecks',
        'dictionaryAnkiWordFields',
        'dictionaryAnkiSentenceFields',
        'dictionaryAnkiSentenceTokenMatchStrategy',
        'dictionaryAnkiMatureCutoff',
        'dictionaryAnkiTreatSuspended',
        'dictionaryTokenStyling',
        'dictionaryTokenStylingThickness',
        'dictionaryColorizeFullyKnownTokens',
        'dictionaryTokenStatusColors',
    ],
};
export const textSubtitleSettingsSchema = {
    id: '/TextSubtitleSettings',
    type: 'object',
    properties: {
        subtitleColor: {
            type: 'string',
        },
        subtitleSize: {
            type: 'number',
        },
        subtitleThickness: {
            type: 'number',
        },
        subtitleOutlineThickness: {
            type: 'number',
        },
        subtitleShadowColor: {
            type: 'string',
        },
        subtitleBackgroundOpacity: {
            type: 'number',
        },
        subtitleBackgroundColor: {
            type: 'string',
        },
        subtitleFontFamily: {
            type: 'string',
        },
        subtitleCustomStyles: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    key: {
                        type: 'string',
                    },
                    value: {
                        type: 'string',
                    },
                },
            },
        },
        subtitleBlur: {
            type: 'boolean',
        },
    },
    required: [
        'subtitleColor',
        'subtitleSize',
        'subtitleThickness',
        'subtitleOutlineThickness',
        'subtitleShadowColor',
        'subtitleBackgroundOpacity',
        'subtitleBackgroundColor',
        'subtitleFontFamily',
        'subtitleCustomStyles',
        'subtitleBlur',
    ],
};
