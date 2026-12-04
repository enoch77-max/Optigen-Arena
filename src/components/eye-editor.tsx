"use client";

import type { KeyboardEvent, ReactNode } from "react";
import { EYE_FIELD_LABELS, getEyeField, type EyeField } from "../lib/eye-values";
import type { Prescription } from "../lib/prescriptions";
import "./eye-editor.css";

type Props = {
  /** Keeps input ids unique when several sets are listed (batch). */
  idPrefix: string;
  values: Prescription;
  invalid: readonly EyeField[];
  /** Shown above the grid, e.g. "1 · ARUN KUMAR" in a batch. */
  caption?: ReactNode;
  /** Small status text in the free space beside P.D (saving, saved…). */
  status?: ReactNode;
  disabled?: boolean;
  onChange: (field: EyeField, value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
};

const NUMERIC = /^[+-]?[\d.]*$/;

/** Phone number pads have no minus key, so one tap flips the sign instead. */
function flipSign(value: string): string {
  const text = value.trim();
  if (text.startsWith("-")) return `+${text.slice(1)}`;
  if (text.startsWith("+")) return `-${text.slice(1)}`;
  return `-${text}`;
}

/**
 * One prescription laid out exactly as it is written — SPH, CYL, AXIS for R/E and L/E, then P.D.
 * The labels are fixed text; only the seven values can be typed.
 */
export function EyeEditor({ idPrefix, values, invalid, caption, status, disabled, onChange, onKeyDown }: Props) {
  const cell = (field: EyeField, kind: "power" | "axis" | "pd") => {
    const value = getEyeField(values, field);
    const label = EYE_FIELD_LABELS[field];
    const bad = invalid.includes(field);
    return (
      <span className={`eye-cell ${kind} ${bad ? "is-invalid" : ""}`}>
        {kind === "power" && (
          <button type="button" className="eye-sign" tabIndex={-1} disabled={disabled || !NUMERIC.test(value.trim())}
            onClick={() => onChange(field, flipSign(value))} aria-label={`Switch ${label} between plus and minus`} title="Switch + / −">±</button>
        )}
        <input
          id={`${idPrefix}-${field.replace(".", "-")}`}
          value={value}
          disabled={disabled}
          inputMode={kind === "axis" ? "numeric" : NUMERIC.test(value.trim()) ? "decimal" : "text"}
          maxLength={kind === "axis" ? 3 : kind === "pd" ? 11 : 8}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-label={label}
          aria-invalid={bad || undefined}
          onChange={(event) => onChange(field, event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={onKeyDown}
        />
      </span>
    );
  };

  return (
    <div className="eye-editor">
      {caption && <div className="eye-caption">{caption}</div>}
      <div className="eye-grid" role="group" aria-label="Eye values">
        <span aria-hidden="true" />
        <span className="eye-col">SPH</span>
        <span className="eye-col">CYL</span>
        <span className="eye-col">AXIS</span>
        <span className="eye-side">R/E</span>
        {cell("right.sph", "power")}
        {cell("right.cyl", "power")}
        {cell("right.axis", "axis")}
        <span className="eye-side">L/E</span>
        {cell("left.sph", "power")}
        {cell("left.cyl", "power")}
        {cell("left.axis", "axis")}
        <span className="eye-side">P.D</span>
        {cell("pd", "pd")}
        <span className="eye-status" aria-live="polite">{status}</span>
      </div>
      {invalid.length > 0 && (
        <p className="eye-error" role="alert">
          Use numbers like <b>-0.75</b> or <b>+1.25</b>, AXIS <b>0–180</b>, P.D like <b>62.5</b>.
        </p>
      )}
    </div>
  );
}
