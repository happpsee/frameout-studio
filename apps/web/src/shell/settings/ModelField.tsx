import { msg } from '../../i18n';
import type { Provider } from '../../types';
import { hasModelList, modelOptions, type ModelKind } from './model-options';
import Select from '../../ui/Select';

/** Picks a model from the provider's list; the compatible endpoint keeps a free-text name. */
export default function ModelField({
  id,
  label,
  provider,
  kind,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  provider: Provider;
  kind: ModelKind;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  if (!hasModelList(provider))
    return (
      <input
        id={id}
        aria-label={label}
        value={value}
        placeholder={msg('填写服务商提供的模型名称', 'Enter the model name from your provider')}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      />
    );
  return (
    <Select
      className="fo-model-select"
      label={label}
      value={value}
      options={modelOptions(provider, kind, value)}
      onChange={onChange}
      disabled={disabled}
    />
  );
}
