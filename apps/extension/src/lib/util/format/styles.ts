import { Rgb } from '../../model';
import { TextSubtitleSettings } from '../../settings/settings';

export function computeStyles(
    {
        subtitleColor,
        subtitleSize,
        subtitleThickness,
        subtitleOutlineThickness,
        subtitleOutlineColor,
        subtitleShadowThickness,
        subtitleShadowColor,
        subtitleBackgroundOpacity,
        subtitleBackgroundColor,
        subtitleFontFamily,
        subtitleCustomStyles,
    }: TextSubtitleSettings,
    values: { [key: string]: string | number } = {}
) {
    const styles: { [key: string]: any } = {
        ...values,
        color: subtitleColor,
        fontSize: `${subtitleSize}px`,
        fontWeight: String(subtitleThickness),
    };

    if (subtitleOutlineThickness > 0) {
        const thickness = subtitleOutlineThickness;
        const color = subtitleOutlineColor;
        styles['WebkitTextStroke'] = `${color} ${thickness}px`;
        styles['paintOrder'] = `stroke fill`;
    }

    if (subtitleShadowThickness > 0) {
        styles['textShadow'] =
            `0 0 ${subtitleShadowThickness}px ${subtitleShadowColor}, 0 0 ${subtitleShadowThickness}px ${subtitleShadowColor}, 0 0 ${subtitleShadowThickness}px ${subtitleShadowColor}, 0 0 ${subtitleShadowThickness}px ${subtitleShadowColor}`;
    }

    if (subtitleBackgroundOpacity > 0) {
        const opacity = subtitleBackgroundOpacity;
        const color = subtitleBackgroundColor;
        const { r, g, b } = hexToRgb(color);
        styles['backgroundColor'] = `rgba(${r}, ${g}, ${b}, ${opacity})`;
    }

    if (subtitleFontFamily && subtitleFontFamily.length > 0) {
        styles['fontFamily'] = `'${subtitleFontFamily}'`;
    }

    for (const customStyle of subtitleCustomStyles) {
        let key;

        if (
            customStyle.key.startsWith('webkit') ||
            customStyle.key.startsWith('moz') ||
            customStyle.key.startsWith('ms') ||
            /^o[A-Z].*/.test(customStyle.key)
        ) {
            key = customStyle.key.charAt(0).toUpperCase() + customStyle.key.slice(1);
        } else {
            key = customStyle.key;
        }

        if (!isNumeric(key)) {
            // A bug has allowed style keys that look like '0', '1',... to make it into some users' settings
            // Using such a style key with react crashes the app, so filter them out here
            styles[key] = customStyle.value;
        }
    }

    return styles;
}

export function isNumeric(str: string) {
    return !isNaN(Number(str));
}

// https://stackoverflow.com/questions/63116039/camelcase-to-kebab-case
function kebabize(str: string) {
    const kebabized = str.replace(/[A-Z]+(?![a-z])|[A-Z]/g, ($, ofs) => (ofs ? '-' : '') + $.toLowerCase());

    if (
        kebabized.startsWith('webkit-') ||
        kebabized.startsWith('moz-') ||
        kebabized.startsWith('ms-') ||
        kebabized.startsWith('o-')
    ) {
        return `-${kebabized}`;
    }

    return kebabized;
}

export function computeStyleString(
    styleSettings: TextSubtitleSettings,
    values: { [key: string]: string | number } = {}
) {
    const stylesMap = computeStyles(styleSettings, values);
    const styleList = [];

    for (const [key, value] of Object.entries(stylesMap)) {
        styleList.push(`${kebabize(key)}: ${value} !important`);
    }

    return styleList.join(';');
}

// https://stackoverflow.com/questions/5623838/rgb-to-hex-and-hex-to-rgb
export function hexToRgb(hex: string): Rgb {
    var result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);

    if (!result) {
        return { r: 255, g: 255, b: 255 };
    }

    return {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16),
    };
}

export function hex2ToPercent(hex: string): number {
    const parsed = Number.parseInt(hex.replace('#', ''), 16);
    if (!Number.isFinite(parsed)) return 1;
    return Math.max(0, Math.min(255, parsed)) / 255;
}

export function percentToHex2(percent: number): string {
    const hex = Math.round(Math.max(0, Math.min(1, percent)) * 255)
        .toString(16)
        .toUpperCase();
    return hex.length === 1 ? `0${hex}` : hex;
}
