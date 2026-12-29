import SettingsTextField from '../SettingsTextField';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import AddItemAdornment from '../AddItemAdornment';

export const defaultDeckName = 'Sentences';

export const defaultNoteType = {
    modelName: 'Sentence Card',
    inOrderFields: ['Sentence', 'Word', 'Definition', 'Image', 'Audio', 'Source', 'URL'],
    css: `.card {
  font-family: arial;
  font-size: 20px;
  text-align: center;
  color: white;
  background-color: black;
}

.image {
  width: auto;
  height: auto;
  max-width: 500px;
  max-height: 500px;
  margin-left: auto;
  margin-right: auto;
}

.front {
  font-size: 30px;
}`,
    cardTemplates: [
        {
            Front: `<div class="front">{{Sentence}}</div>`,
            Back: `<div class="front">{{Sentence}}</div>
<hr id=answer>
{{Definition}}
<p/>
<div class="image">
{{Image}}
</div>
<p/>
{{Audio}}
<p/>
{{Source}}
<p/>
{{URL}}`,
        },
    ],
};

interface AddCustomFieldProps {
    onAddCustomField: (fieldName: string) => void;
}

export function AddCustomField({ onAddCustomField }: AddCustomFieldProps) {
    const { t } = useTranslation();
    const [fieldName, setFieldName] = useState<string>('');

    return (
        <SettingsTextField
            label={t('settings.addCustomField')}
            placeholder={t('settings.customFieldName')!}
            fullWidth
            value={fieldName}
            color="primary"
            onChange={(e) => setFieldName(e.target.value)}
            slotProps={{
                input: {
                    endAdornment: (
                        <AddItemAdornment
                            disabled={fieldName.trim() === ''}
                            onClick={() => {
                                onAddCustomField(fieldName.trim());
                                setFieldName('');
                            }}
                        />
                    ),
                },
            }}
        />
    );
}
