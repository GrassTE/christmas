import { useState, type ReactNode } from 'react';
import { AlertCircle, Eye, EyeOff } from 'lucide-react';

interface FieldShellProps {
  id: string;
  label: string;
  error?: string;
  hint?: ReactNode;
  counter?: string;
  children: (describedBy: string | undefined) => ReactNode;
  className?: string;
}

function joinIds(...ids: Array<string | false | undefined>): string | undefined {
  const list = ids.filter((item): item is string => Boolean(item));
  return list.length > 0 ? list.join(' ') : undefined;
}

function FieldShell({ id, label, error, hint, counter, children, className }: FieldShellProps) {
  const errorId = `${id}-error`;
  const hintId = hint || counter ? `${id}-hint` : undefined;
  return (
    <div className={`field${error ? ' field--invalid' : ''}${className ? ` ${className}` : ''}`}>
      <div className="field__label-row">
        <label htmlFor={id} className="field__label">
          {label}
        </label>
        {counter ? (
          <span className="field__counter" aria-hidden="true">
            {counter}
          </span>
        ) : null}
      </div>
      {children(joinIds(hintId, error ? errorId : undefined))}
      {hint ? (
        <p id={hintId} className="field__hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="field__error" role="alert">
          <AlertCircle size={13} aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

interface TextFieldProps {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId: string;
  error?: string;
  hint?: ReactNode;
  type?: 'text' | 'tel' | 'email';
  autoComplete?: string;
  inputMode?: 'text' | 'tel' | 'email' | 'numeric';
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onBlur?: () => void;
  className?: string;
}

export function TextField({
  id,
  name,
  label,
  value,
  onChange,
  testId,
  error,
  hint,
  type = 'text',
  autoComplete,
  inputMode,
  placeholder,
  disabled,
  autoFocus,
  onBlur,
  className,
}: TextFieldProps) {
  return (
    <FieldShell id={id} label={label} error={error} hint={hint} className={className}>
      {(describedBy) => (
        <input
          id={id}
          name={name}
          type={type}
          className="text-input"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          data-testid={testId}
          autoComplete={autoComplete}
          inputMode={inputMode}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          spellCheck={false}
        />
      )}
    </FieldShell>
  );
}

interface SelectFieldProps {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
  testId: string;
  error?: string;
  hint?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
}

export function SelectField({
  id,
  name,
  label,
  value,
  onChange,
  options,
  testId,
  error,
  hint,
  placeholder,
  disabled,
}: SelectFieldProps) {
  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      {(describedBy) => (
        <select
          id={id}
          name={name}
          className="text-input select-input"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          data-testid={testId}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        >
          <option value="" disabled>
            {placeholder ?? `请选择${label}`}
          </option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </FieldShell>
  );
}

interface PasswordFieldProps {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId: string;
  error?: string;
  hint?: ReactNode;
  autoComplete?: string;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onBlur?: () => void;
}

export function PasswordField({
  id,
  name,
  label,
  value,
  onChange,
  testId,
  error,
  hint,
  autoComplete,
  placeholder,
  disabled,
  autoFocus,
  onBlur,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      {(describedBy) => (
        <div className="password-input">
          <input
            id={id}
            name={name}
            type={visible ? 'text' : 'password'}
            className="text-input text-input--password"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onBlur={onBlur}
            data-testid={testId}
            autoComplete={autoComplete}
            placeholder={placeholder}
            disabled={disabled}
            autoFocus={autoFocus}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            spellCheck={false}
          />
          <button
            type="button"
            className="password-toggle"
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? '隐藏密码' : '显示密码'}
            aria-pressed={visible}
            aria-controls={id}
            disabled={disabled}
            tabIndex={0}
          >
            {visible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
          </button>
        </div>
      )}
    </FieldShell>
  );
}

interface TextAreaFieldProps {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId: string;
  error?: string;
  hint?: ReactNode;
  counter?: string;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  onBlur?: () => void;
}

export function TextAreaField({
  id,
  name,
  label,
  value,
  onChange,
  testId,
  error,
  hint,
  counter,
  rows = 3,
  placeholder,
  disabled,
  onBlur,
}: TextAreaFieldProps) {
  return (
    <FieldShell id={id} label={label} error={error} hint={hint} counter={counter}>
      {(describedBy) => (
        <textarea
          id={id}
          name={name}
          className="text-input text-area"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          data-testid={testId}
          rows={rows}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
      )}
    </FieldShell>
  );
}

interface FormAlertProps {
  message: string | null;
  testId: string;
  tone?: 'error' | 'success';
  className?: string;
}

/** General form-level feedback. Errors use role="alert"; successes role="status". */
export function FormAlert({ message, testId, tone = 'error', className }: FormAlertProps) {
  if (!message) return null;
  if (tone === 'success') {
    return (
      <p className={`form-alert form-alert--success${className ? ` ${className}` : ''}`} data-testid={testId} role="status">
        <span className="form-alert__dot" aria-hidden="true" />
        <span>{message}</span>
      </p>
    );
  }
  return (
    <p className={`form-alert${className ? ` ${className}` : ''}`} data-testid={testId} role="alert">
      <AlertCircle size={16} aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}
