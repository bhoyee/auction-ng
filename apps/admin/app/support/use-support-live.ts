'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { connectSupportLive } from '@auction-ng/api-client/support';
import {
  SUPPORT_TYPING_SHOW_MS,
  type SupportSeenEvent,
  type SupportTypingEvent,
} from '@auction-ng/shared';

// Support live layer for the staff screens (part 2a, 2026-12-06): change
// signals, typing dots, buyers' online dots, "seen" markers, and the new
// message sound and tab-title count.

export type TypingEntry = Omit<SupportTypingEvent, 'typing'> & {
  until: number;
};
type Live = ReturnType<typeof connectSupportLive>;

/** A soft two-note chime made in the browser, so there is no sound file. */
function chime() {
  try {
    const Context =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Context) return;
    const audio = new Context();
    const gain = audio.createGain();
    gain.connect(audio.destination);
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, audio.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.5);
    [660, 880].forEach((hz, i) => {
      const tone = audio.createOscillator();
      tone.type = 'sine';
      tone.frequency.value = hz;
      tone.connect(gain);
      tone.start(audio.currentTime + i * 0.12);
      tone.stop(audio.currentTime + 0.5);
    });
    setTimeout(() => void audio.close().catch(() => undefined), 800);
  } catch {
    // No sound is fine.
  }
}

export function useSupportLive(
  realtimeUrl: string,
  credentials: { accessToken: string; deviceId: string },
  options: { me: string; sound: boolean; titleCount: boolean },
) {
  const [live, setLive] = useState<'unknown' | 'up' | 'lost'>('unknown');
  const [signal, setSignal] = useState({
    id: '',
    n: 0,
    type: 'any' as 'message' | 'ticket' | 'any',
  });
  const [typing, setTyping] = useState<Record<string, TypingEntry[]>>({});
  const [seen, setSeen] = useState<Record<string, SupportSeenEvent>>({});
  const [online, setOnline] = useState<Set<string>>(() => new Set());
  const socket = useRef<Live | null>(null);
  const prefs = useRef(options);
  prefs.current = options;
  const unseen = useRef(0);
  const baseTitle = useRef('');

  useEffect(() => {
    const connection = connectSupportLive(realtimeUrl, credentials, {
      onStatus: (up) =>
        setLive((was) => (up ? 'up' : was === 'unknown' ? 'unknown' : 'lost')),
      onChange: (id, type) => {
        setSignal((s) => ({ id, n: s.n + 1, type }));
        // New messages while this tab is hidden: chime and count.
        if (type === 'message' && document.hidden) {
          if (prefs.current.sound) chime();
          if (prefs.current.titleCount) {
            unseen.current += 1;
            if (!baseTitle.current) baseTitle.current = document.title;
            document.title = `(${unseen.current}) Support`;
          }
        }
      },
      onTyping: (event) => {
        if (event.userId === prefs.current.me) return;
        setTyping((all) => {
          const others = (all[event.conversationId] ?? []).filter(
            (t) => t.userId !== event.userId,
          );
          const { typing: on, ...rest } = event;
          const next = on
            ? [
                ...others,
                { ...rest, until: Date.now() + SUPPORT_TYPING_SHOW_MS },
              ]
            : others;
          return { ...all, [event.conversationId]: next };
        });
      },
      onSeen: (event) =>
        setSeen((all) => {
          const was = all[event.conversationId + ':' + event.by];
          return was && was.sequence >= event.sequence
            ? all
            : { ...all, [event.conversationId + ':' + event.by]: event };
        }),
      onPresence: (event) =>
        setOnline((was) => {
          if (was.has(event.buyerId) === event.online) return was;
          const next = new Set(was);
          if (event.online) next.add(event.buyerId);
          else next.delete(event.buyerId);
          return next;
        }),
    });
    socket.current = connection;
    return () => {
      socket.current = null;
      connection.close();
    };
  }, [realtimeUrl, credentials]);

  // Typing dots fade if the "stopped" message never arrives.
  useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now();
      setTyping((all) => {
        let changed = false;
        const next: Record<string, TypingEntry[]> = {};
        for (const [id, list] of Object.entries(all)) {
          const kept = list.filter((e) => e.until > now);
          if (kept.length !== list.length) changed = true;
          if (kept.length) next[id] = kept;
        }
        return changed ? next : all;
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);

  // Back on the tab: clear the count.
  useEffect(() => {
    const reset = () => {
      if (document.hidden || !unseen.current) return;
      unseen.current = 0;
      document.title = baseTitle.current || document.title;
      baseTitle.current = '';
    };
    document.addEventListener('visibilitychange', reset);
    window.addEventListener('focus', reset);
    return () => {
      document.removeEventListener('visibilitychange', reset);
      window.removeEventListener('focus', reset);
    };
  }, []);

  const watch = useCallback((buyerIds: string[]) => {
    socket.current?.watch(buyerIds, (ids) => setOnline(new Set(ids)));
  }, []);
  const sendTyping = useCallback(
    (conversationId: string, on: boolean, note: boolean) =>
      socket.current?.typing(conversationId, on, note),
    [],
  );
  return { live, signal, typing, seen, online, watch, sendTyping };
}
export type SupportLive = ReturnType<typeof useSupportLive>;
