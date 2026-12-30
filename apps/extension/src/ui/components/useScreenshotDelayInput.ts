import { useEffect, useState } from 'react';

const integer = /^-?\d+$/;

// Keep partial edits while typing. Only complete, signed integers are settings.
export function useScreenshotDelayInput(delay: number, save: (value: number) => void) {
    const [value, setValue] = useState(String(delay));

    useEffect(() => {
        setValue(String(delay));
    }, [delay]);

    return {
        value,
        onInput(text: string) {
            setValue(text);
            if (integer.test(text)) save(Number(text));
        },
        onBlur() {
            if (!integer.test(value)) setValue(String(delay));
        },
    };
}
