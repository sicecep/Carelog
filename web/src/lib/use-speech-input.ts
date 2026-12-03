"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

// Voice input for note fields (DESIGN.md §8.2, docs/design/logging-sheet.md §1).
// The Web Speech API is missing from several Android browsers, so callers hide
// the mic when `supported` is false (decided 2026-12-03) instead of showing a
// button that does nothing.

// lib.dom has no SpeechRecognition constructor; this is the part we use.
interface RecognitionResultEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

const noSubscribe = () => () => {};

/**
 * Dictation into a text field. `onText` receives each final phrase; the caller
 * appends it. `supported` is false on the server and in browsers without the
 * API, so the first client render matches the server one.
 */
export function useSpeechInput(locale: string, onText: (text: string) => void) {
  const supported = useSyncExternalStore(noSubscribe, () => recognitionCtor() !== undefined, () => false);
  const [listening, setListening] = useState(false);
  const recognition = useRef<Recognition | null>(null);
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  // Stop the microphone when the field goes away (sheet closed mid-dictation).
  useEffect(() => () => recognition.current?.abort(), []);

  const stop = useCallback(() => {
    recognition.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || recognition.current) return;
    const r = new Ctor();
    r.lang = locale === "en" ? "en-US" : "id-ID";
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (result.isFinal) onTextRef.current(result[0].transcript.trim());
      }
    };
    // Permission denied, no speech, network: end quietly; the field still works by typing.
    r.onerror = () => r.abort();
    r.onend = () => {
      recognition.current = null;
      setListening(false);
    };
    recognition.current = r;
    setListening(true);
    r.start();
  }, [locale]);

  return { supported, listening, start, stop };
}
