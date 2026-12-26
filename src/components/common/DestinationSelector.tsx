import { useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { getPageDestinations, sanitizeLinkUrl } from '../../utils/pageRegistry';

interface DestinationSelectorProps {
  value: string;
  onChange: (nextHref: string) => void;
  includeUnpublished?: boolean;
  includePortalRoutes?: boolean;
  includeSkillsHub?: boolean;
  allowEmpty?: boolean;
  allowExternal?: boolean;
  allowMailto?: boolean;
  allowHash?: boolean;
  placeholder?: string;
  layout?: 'stack' | 'inline';
  className?: string;
  selectClassName?: string;
  inputClassName?: string;
  showInput?: boolean;
  ariaLabel?: string;
}

export function DestinationSelector({
  value,
  onChange,
  includeUnpublished = false,
  includePortalRoutes = false,
  includeSkillsHub = false,
  allowEmpty = true,
  allowExternal = true,
  allowMailto = true,
  allowHash = true,
  placeholder = '/page/download or https://...',
  layout = 'stack',
  className = '',
  selectClassName = '',
  inputClassName = '',
  showInput = true,
  ariaLabel = 'Destination page',
}: DestinationSelectorProps) {
  const { sitePages } = useApp();

  const options = useMemo(
    () =>
      getPageDestinations(sitePages, {
        includeUnpublished,
        includePortalRoutes,
        includeSkillsHub,
      }),
    [sitePages, includeUnpublished, includePortalRoutes, includeSkillsHub]
  );

  const systemOptions = options.filter((o) => o.kind === 'system');
  const customOptions = options.filter((o) => o.kind === 'custom');

  const trimmed = (value || '').trim();
  const matchedOption = options.find((o) => o.href === trimmed);
  const selectValue = !trimmed && allowEmpty ? '' : matchedOption ? matchedOption.href : '__custom__';

  const validation = trimmed
    ? sanitizeLinkUrl(trimmed, { allowExternal, allowMailto, allowHash })
    : { valid: true as const, href: '', kind: 'internal' as const };

  const baseInputCls =
    'w-full px-2.5 py-1.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg';

  return (
    <div className={className}>
      <div
        className={
          layout === 'inline'
            ? 'flex flex-col sm:flex-row gap-1.5'
            : 'space-y-1.5'
        }
      >
        <select
          aria-label={ariaLabel}
          value={selectValue}
          onChange={(e) => {
            const next = e.target.value;
            if (next === '__custom__') return;
            onChange(next);
          }}
          className={`${baseInputCls} ${layout === 'inline' ? 'min-w-0 sm:w-1/2' : ''} ${selectClassName}`}
        >
          {allowEmpty && <option value="">None (No link)</option>}
          <optgroup label="System Pages">
            {systemOptions.map((opt) => (
              <option key={opt.id} value={opt.href}>
                {opt.label}
              </option>
            ))}
          </optgroup>
          {customOptions.length > 0 && (
            <optgroup label="Custom Pages">
              {customOptions.map((opt) => (
                <option key={opt.id} value={opt.href}>
                  {opt.label}
                </option>
              ))}
            </optgroup>
          )}
          <option value="__custom__">Custom URL / External Link</option>
        </select>

        {showInput && (
          <input
            type="text"
            value={value || ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            aria-label={`${ariaLabel} URL`}
            className={`${baseInputCls} font-mono-tabular ${
              layout === 'inline' ? 'min-w-0 sm:w-1/2' : ''
            } ${
              !validation.valid ? 'border-rose-500 dark:border-rose-400' : ''
            } ${inputClassName}`}
          />
        )}
      </div>

      {!validation.valid && (
        <p role="alert" className="mt-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
          {validation.error}
        </p>
      )}
    </div>
  );
}
