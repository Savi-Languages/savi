import { useExtensionSurfaceSettings } from '../hooks/use-extension-surface-settings';
import ExtensionTheme from './ExtensionTheme';
import { useMemo } from 'react';
import SidePanel from './SidePanel';
import { createTheme } from '@/lib/theme';
import Paper from '@mui/material/Paper';
import { StyledEngineProvider } from '@mui/material/styles';

const SidePanelUi = () => {
    const { dictionaryProvider, settingsProvider, settings, extension } =
        useExtensionSurfaceSettings('sidePanel');
    const theme = useMemo(() => settings && createTheme(settings.themeType), [settings]);

    if (!settings || theme === undefined) {
        return null;
    }

    return (
        <StyledEngineProvider injectFirst>
            <ExtensionTheme theme={theme}>
                <Paper square style={{ width: '100%', height: '100%' }}>
                    <SidePanel
                        dictionaryProvider={dictionaryProvider}
                        settingsProvider={settingsProvider}
                        settings={settings}
                        extension={extension}
                    />
                </Paper>
            </ExtensionTheme>
        </StyledEngineProvider>
    );
};

export default SidePanelUi;
