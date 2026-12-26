import { useEffect, useRef, useState } from 'react';

/** The part of the browser's speech recognition used here. It has no types of its own yet. */
interface Recognizer {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
}

const { SpeechRecognition, webkitSpeechRecognition } = window as unknown as Record<
  string,
  (new () => Recognizer) | undefined
>;
const Recognition = SpeechRecognition ?? webkitSpeechRecognition;

/** False in browsers without speech recognition. Typing always works. */
export const canListen = Recognition !== undefined;

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked for this site. You can still type.',
  'service-not-allowed': 'Your browser has turned speech recognition off. You can still type.',
  'audio-capture': 'No microphone was found. You can still type.',
  'no-speech': 'We did not hear anything. Try again, or type.',
  network: 'Speech recognition needs a connection. You can still type.',
};

/** Turns one spoken question into text. Nothing is sent until the fan sends it. */
export function useVoice(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const active = useRef<Recognizer | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const start = () => {
    if (!Recognition) return;
    const recognizer = new Recognition();
    recognizer.lang = 'en-IN';
    recognizer.interimResults = true;
    recognizer.onresult = ({ results }) =>
      onText(Array.from(results, (result) => result[0]?.transcript ?? '').join(''));
    recognizer.onerror = ({ error }) => {
      if (error !== 'aborted') setProblem(PROBLEMS[error] ?? 'That did not work. Please type it.');
    };
    recognizer.onend = () => setListening(false);
    active.current = recognizer;
    setProblem(null);
    setListening(true);
    recognizer.start();
  };

  return { listening, problem, start, stop: () => active.current?.abort() };
}

/** Reads an answer aloud, for a fan who asked aloud. */
export function speak(text: string): void {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}
