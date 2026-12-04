import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { Place } from "../api/types";

interface Props {
  label: string;
  value: Place | null;
  onChange: (p: Place | null) => void;
  placeholder: string;
  marker: "origin" | "destination";
}

export function PlaceInput({ label, value, onChange, placeholder, marker }: Props) {
  const [text, setText] = useState(value?.label ?? "");
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const listId = useId();
  const typed = useRef(false);

  useEffect(() => {
    if (!typed.current) setText(value?.label ?? "");
  }, [value]);

  useEffect(() => {
    if (!typed.current) return;
    const q = text.trim();
    if (q.length < 2) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const found = await api.geocode(q, ctrl.signal);
        setResults(found);
        setActive(0);
        setOpen(true);
      } catch {
        /* aborted or offline: keep previous suggestions */
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [text]);

  const choose = (p: Place) => {
    typed.current = false;
    setText(p.label);
    setOpen(false);
    onChange(p);
  };

  return (
    <label className="field place-field">
      <span className="field-label">
        <i className={`dot ${marker}`} aria-hidden /> {label}
      </span>
      <div className="combo">
        <input
          type="text"
          value={text}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          onChange={(e) => {
            typed.current = true;
            setText(e.target.value);
            if (value) onChange(null);
          }}
          onFocus={() => results.length && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (!open || !results.length) return;
            if (e.key === "ArrowDown") setActive((a) => (a + 1) % results.length);
            else if (e.key === "ArrowUp") setActive((a) => (a - 1 + results.length) % results.length);
            else if (e.key === "Enter") choose(results[active]);
            else if (e.key === "Escape") setOpen(false);
            else return;
            e.preventDefault();
          }}
        />
        {loading && <span className="spinner small" aria-label="Searching" />}
        {open && results.length > 0 && (
          <ul className="suggestions" id={listId} role="listbox">
            {results.map((r, i) => (
              <li
                key={`${r.label}-${i}`}
                role="option"
                aria-selected={i === active}
                className={i === active ? "active" : ""}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(r);
                }}
                onMouseEnter={() => setActive(i)}
              >
                {r.label}
              </li>
            ))}
          </ul>
        )}
      </div>
    </label>
  );
}
