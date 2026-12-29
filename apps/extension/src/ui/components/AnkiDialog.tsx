import { timestampSliderLabel } from './TimestampSliderLabel';
import LogoIcon from '@/ui/components/LogoIcon';
import React from 'react';
import { useState } from 'react';
import Badge from '@mui/material/Badge';
import Button from '@mui/material/Button';
import AnkiCardField from './AnkiCardField';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import RestoreIcon from '@mui/icons-material/Restore';
import SettingsIcon from '@mui/icons-material/Settings';
import CloseIcon from '@mui/icons-material/Close';
import SearchIcon from '@mui/icons-material/Search';
import Slider from '@mui/material/Slider';
import Toolbar from '@mui/material/Toolbar';
import Tooltip from './Tooltip';
import Typography from '@mui/material/Typography';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import DoneIcon from '@mui/icons-material/Done';
import ListField from './ListField';
import { isFirefox } from '@/lib/browser-detection';
import SentenceField from './SentenceField';
import WordField from './WordField';
import AudioField from './AudioField';
import ImageField from './ImageField';
import ImageDialog from './ImageDialog';
import MiniProfileSelector from './MiniProfileSelector';
import Alert from '@mui/material/Alert';
import AnkiDialogButton from './AnkiDialogButton';
import TutorialBubble from './TutorialBubble';
import AnkiDialogTutorialBubble from './AnkiDialogTutorialBubble';
import CardSelectView from './CardSelectView';
import { type AnkiDialogProps, TutorialStep, ValueLabelComponent, quickSelectShortcut } from './anki-dialog/model';
import { useCardDraft } from './anki-dialog/useCardDraft';
import { useCardSelection } from './anki-dialog/useCardSelection';
import { useCardExport } from './anki-dialog/useCardExport';
export { type AnkiDialogState } from './anki-dialog/model';

const AnkiDialog = (props: AnkiDialogProps) => {
    const {
        open,
        disabled,
        card,
        onCancel,
        onSoakNotes,
        onOpenSettings,
        onRerecord,
        settings,
        anki,
        openCardSelectDialogActionRef,
        profiles,
        activeProfile,
        onSetActiveProfile,
        lastSelectedExportMode,
        showQuickSelectFtue,
        onDismissShowQuickSelectFtue,
        inTutorial,
    } = props;
    const cardDraft = useCardDraft(props);
    const {
        cardSelectDialogOpen,
        imageDialogOpen,
        classes,
        t,
        ankiIsAvailable,
        dialogRefCallback,
        text,
        width,
        selectedSubtitles,
        definition,
        setDefinition,
        word,
        setWord,
        image,
        audioClip,
        timestampInterval,
        lastAppliedTimestampIntervalToAudio,
        handlePlayAudio,
        source,
        setSource,
        url,
        setUrl,
        track1,
        track2,
        track3,
        customFieldValues,
        tags,
        setTags,
        timestampBoundaryInterval,
        timestampMarks,
        lastAppliedTimestampIntervalToText,
        setCardSelectDialogOpen,
        imageTimestampInterval,
        selectedNoteIdsToUpdate,
        setSelectedNoteIdsToUpdate,
    } = cardDraft;
    const cardSelection = useCardSelection(props, cardDraft);
    const {
        ankiFieldModels,
        handleSentenceTextChange,
        handleViewImage,
        handleCopyImageToClipboard,
        handleTrack1TextChange,
        handleTrack2TextChange,
        handleTrack3TextChange,
        handleCustomFieldChange,
        handleTimestampIntervalChange,
        handleResetTimestampInterval,
        handleZoomInTimestampInterval,
        handleZoomOutTimestampInterval,
        disableApplyTextSelection,
        handleApplyTimestampIntervalToText,
        handleCloseImageDialog,
        handleImageTimestampChange,
        handleImageTimestampIntervalChange,
    } = cardSelection;
    const cardExport = useCardExport(props, cardDraft);
    const {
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
    } = cardExport;

    if (openCardSelectDialogActionRef) {
        openCardSelectDialogActionRef.current = openCardSelectDialog;
    }

    const [tutorialStep, setTutorialStep] = useState<TutorialStep>(TutorialStep.dialog);
    const effectiveInTutorial = inTutorial && !cardSelectDialogOpen && !imageDialogOpen;

    return (
        <>
            <Dialog open={open} disableRestoreFocus disableEnforceFocus fullWidth maxWidth="sm" onClose={onCancel}>
                <Toolbar sx={{ gap: 1.5, py: 1, borderBottom: 1, borderColor: 'divider', mb: 2 }}>
                    <LogoIcon sx={{ width: 28, height: 28 }} />
                    <AnkiDialogTutorialBubble
                        disabled={!effectiveInTutorial}
                        onConfirm={() => setTutorialStep(TutorialStep.wordField)}
                        show={tutorialStep === TutorialStep.dialog}
                    >
                        <Typography variant="h6" className={classes.title}>
                            {t('ankiDialog.title')}
                        </Typography>
                    </AnkiDialogTutorialBubble>
                    {profiles !== undefined && onSetActiveProfile && (
                        <MiniProfileSelector
                            profiles={profiles}
                            activeProfile={activeProfile}
                            onSetActiveProfile={onSetActiveProfile}
                        />
                    )}
                    {onOpenSettings && (
                        <TutorialBubble
                            placement="bottom"
                            disabled={!effectiveInTutorial}
                            show={tutorialStep === TutorialStep.configure}
                            text={t('ftue.configureAnki')!}
                            onConfirm={() => setTutorialStep(TutorialStep.export)}
                        >
                            <IconButton
                                edge="end"
                                onClick={() => {
                                    if (tutorialStep === TutorialStep.configure) {
                                        setTutorialStep(TutorialStep.export);
                                    }

                                    onOpenSettings();
                                }}
                            >
                                <Badge invisible={ankiIsAvailable} badgeContent={'!'} color="error">
                                    <SettingsIcon />
                                </Badge>
                            </IconButton>
                        </TutorialBubble>
                    )}
                    {onCancel && (
                        <IconButton aria-label={t('action.close')} edge="end" onClick={onCancel}>
                            <CloseIcon />
                        </IconButton>
                    )}
                </Toolbar>
                <DialogContent ref={dialogRefCallback}>
                    <form className={classes.root}>
                        {ankiFieldModels.map((model) => {
                            const key = model.custom ? `custom_${model.key}` : `standard_${model.key}`;

                            return (
                                <React.Fragment key={key}>
                                    {!model.custom && model.key === 'sentence' && model.field.display && (
                                        <SentenceField
                                            text={text}
                                            label={t('ankiDialog.sentence')!}
                                            width={width}
                                            onChangeText={handleSentenceTextChange}
                                            selectedSubtitles={selectedSubtitles}
                                        />
                                    )}
                                    {!model.custom && model.key === 'definition' && model.field.display && (
                                        <AnkiCardField
                                            multiline
                                            label={t('ankiDialog.definition')}
                                            value={definition}
                                            onChange={(event) => setDefinition(event.target.value)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'word' && model.field.display && (
                                        <WordField
                                            anki={anki}
                                            disabled={disabled}
                                            text={word}
                                            onText={setWord}
                                            wordField={settings.wordField}
                                            disableTutorial={!effectiveInTutorial}
                                            showTutorial={tutorialStep === TutorialStep.wordField}
                                            onConfirmTutorial={() => setTutorialStep(TutorialStep.configure)}
                                        />
                                    )}
                                    {image && !model.custom && model.key === 'image' && model.field.display && (
                                        <ImageField
                                            onViewImage={handleViewImage}
                                            image={image}
                                            onCopyImageToClipboard={handleCopyImageToClipboard}
                                            copyEnabled={!isFirefox}
                                        />
                                    )}
                                    {audioClip && !model.custom && model.key === 'audio' && model.field.display && (
                                        <AudioField
                                            audioClip={audioClip}
                                            timestampIntervalSelectionNotApplied={
                                                timestampInterval?.[0] !== lastAppliedTimestampIntervalToAudio?.[0] ||
                                                timestampInterval?.[1] !== lastAppliedTimestampIntervalToAudio?.[1]
                                            }
                                            onRerecord={onRerecord}
                                            onPlayAudio={handlePlayAudio}
                                        />
                                    )}
                                    {!model.custom && model.key === 'source' && model.field.display && (
                                        <AnkiCardField
                                            label={t('ankiDialog.source')}
                                            value={source}
                                            onChange={(e) => setSource(e.target.value)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'url' && model.field.display && card.url && (
                                        <AnkiCardField
                                            label={t('ankiDialog.url')}
                                            value={url}
                                            onChange={(e) => setUrl(e.target.value)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track1' && model.field.display && (
                                        <SentenceField
                                            text={track1}
                                            label={t('ankiDialog.track1')}
                                            width={width}
                                            onChangeText={handleTrack1TextChange}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 0)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track2' && model.field.display && (
                                        <SentenceField
                                            text={track2}
                                            label={t('ankiDialog.track2')}
                                            width={width}
                                            onChangeText={handleTrack2TextChange}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 1)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track3' && model.field.display && (
                                        <SentenceField
                                            text={track3}
                                            label={t('ankiDialog.track3')}
                                            width={width}
                                            onChangeText={handleTrack3TextChange}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 2)}
                                        />
                                    )}
                                    {model.custom && model.field.display && (
                                        <AnkiCardField
                                            multiline
                                            label={model.key}
                                            value={customFieldValues[model.key] || ''}
                                            onChange={(event) => handleCustomFieldChange(model.key, event.target.value)}
                                        />
                                    )}
                                </React.Fragment>
                            );
                        })}
                        <ListField
                            variant="filled"
                            label="Tags"
                            helperText={t('ankiDialog.tagList')}
                            fullWidth
                            color="primary"
                            items={tags}
                            onItemsChange={(newTags) => setTags(newTags)}
                        />
                        {timestampInterval && timestampBoundaryInterval && timestampMarks && (
                            <Grid container direction="row">
                                <Grid item style={{ flexGrow: 1 }}>
                                    <Slider
                                        slots={{ valueLabel: ValueLabelComponent }}
                                        value={timestampInterval}
                                        valueLabelFormat={timestampSliderLabel}
                                        onChange={handleTimestampIntervalChange}
                                        min={timestampBoundaryInterval[0]}
                                        max={timestampBoundaryInterval[1]}
                                        marks={timestampMarks}
                                        step={1}
                                        valueLabelDisplay="auto"
                                        className={classes.rangeSelectSlider}
                                        color="primary"
                                    />
                                </Grid>
                                <Grid item>
                                    <Tooltip title={t('ankiDialog.resetSlider')!}>
                                        <span>
                                            <IconButton
                                                edge="end"
                                                style={{ marginTop: -4 }}
                                                onClick={handleResetTimestampInterval}
                                            >
                                                <RestoreIcon fontSize="small" />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                </Grid>
                                <Grid item>
                                    <Tooltip title={t('ankiDialog.zoomIn')!}>
                                        <span>
                                            <IconButton
                                                edge="end"
                                                style={{ marginTop: -4 }}
                                                onClick={handleZoomInTimestampInterval}
                                            >
                                                <ZoomInIcon fontSize="small" />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                </Grid>
                                <Grid item>
                                    <Tooltip title={t('ankiDialog.zoomOut')!}>
                                        <span>
                                            <IconButton
                                                edge="end"
                                                style={{ marginTop: -4 }}
                                                onClick={handleZoomOutTimestampInterval}
                                            >
                                                <ZoomOutIcon fontSize="small" />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                </Grid>
                                <Grid item>
                                    <Tooltip title={t('ankiDialog.applySelection')!}>
                                        <span>
                                            <IconButton
                                                edge="end"
                                                style={{ marginTop: -4 }}
                                                disabled={
                                                    !timestampInterval ||
                                                    (lastAppliedTimestampIntervalToText !== undefined &&
                                                        timestampInterval[0] ===
                                                            lastAppliedTimestampIntervalToText[0] &&
                                                        timestampInterval[1] ===
                                                            lastAppliedTimestampIntervalToText[1]) ||
                                                    disableApplyTextSelection
                                                }
                                                onClick={handleApplyTimestampIntervalToText}
                                            >
                                                <DoneIcon fontSize="small" />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                </Grid>
                            </Grid>
                        )}
                        {onSoakNotes && !inTutorial && (
                            <Button type="button" disabled={disabled} onClick={onSoakNotes}>
                                Save Soak notes
                            </Button>
                        )}
                    </form>
                    {showQuickSelectFtue && lastSelectedExportMode !== undefined && (
                        <Alert
                            severity="info"
                            action={
                                <Button onClick={onDismissShowQuickSelectFtue} size="small">
                                    {t('action.ok')}
                                </Button>
                            }
                        >
                            {t('ankiDialog.quickSelectFtue', { shortcut: quickSelectShortcut })}
                        </Alert>
                    )}
                </DialogContent>
                <DialogActions>
                    <Tooltip title={t('cardSelectUi.title')}>
                        <AnkiDialogButton
                            ref={updateSpecificButtonRef}
                            disabled={disabled}
                            focusVisible={focusedAction === 'updateSpecific'}
                            onBlurVisible={handleActionBlur}
                            onClick={() => setCardSelectDialogOpen(true)}
                            component={(props) => (
                                <IconButton color="primary" size="small" {...props}>
                                    <SearchIcon />
                                </IconButton>
                            )}
                        />
                    </Tooltip>
                    <AnkiDialogButton
                        ref={openInAnkiButtonRef}
                        disabled={disabled}
                        focusVisible={focusedAction === 'gui'}
                        onBlurVisible={handleActionBlur}
                        onClick={handleOpenInAnki}
                    >
                        {t('ankiDialog.openInAnki')}
                    </AnkiDialogButton>
                    <AnkiDialogButton
                        ref={updateLastButtonRef}
                        disabled={disabled}
                        focusVisible={focusedAction === 'updateLast'}
                        onBlurVisible={handleActionBlur}
                        onClick={handleUpdateLastCard}
                    >
                        {t('ankiDialog.updateLastCard')}
                    </AnkiDialogButton>
                    <AnkiDialogButton
                        ref={exportButtonRef}
                        disabled={disabled}
                        focusVisible={focusedAction === 'default'}
                        onBlurVisible={handleActionBlur}
                        onClick={handleExport}
                    >
                        {t('ankiDialog.export')}
                    </AnkiDialogButton>
                </DialogActions>
            </Dialog>
            <ImageDialog
                open={open && imageDialogOpen}
                image={image}
                interval={timestampBoundaryInterval}
                timestampInterval={imageTimestampInterval}
                onClose={handleCloseImageDialog}
                onTimestampChange={handleImageTimestampChange}
                onTimestampIntervalChange={handleImageTimestampIntervalChange}
            />
            <CardSelectView
                open={cardSelectDialogOpen}
                anki={anki}
                ankiSettings={settings}
                disabled={disabled}
                selectedNoteIds={selectedNoteIdsToUpdate ?? []}
                onSelect={setSelectedNoteIdsToUpdate}
                onUpdate={(noteIds) => handleUpdateSelectedCards(noteIds)}
                onClose={() => setCardSelectDialogOpen(false)}
            />
        </>
    );
};

export default AnkiDialog;
