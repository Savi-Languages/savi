import CssBaseline from '@mui/material/CssBaseline';
import ThemeProvider from '@mui/material/styles/ThemeProvider';
import type { Theme } from '@mui/material/styles';
import type { PropsWithChildren } from 'react';

export default function ExtensionTheme({
    theme,
    children,
}: PropsWithChildren<{ theme: Theme }>) {
    return (
        <ThemeProvider theme={theme}>
            <CssBaseline />
            {children}
        </ThemeProvider>
    );
}
