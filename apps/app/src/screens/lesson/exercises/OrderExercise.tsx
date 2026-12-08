import { shuffle } from '@linguapop/domain';
import type { ExerciseOf } from '@linguapop/domain';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useServices } from '../../../composition/context';
import { t } from '../../../i18n';
import styles from './Exercise.module.css';
import { dropIndex, moveItem, type TokenRect } from './order-drag';
import type { ExerciseProps } from './types';

type Token = { word: string; id: number };

/** Píxeles que debe moverse el puntero para que un toque cuente como arrastre. */
const DRAG_THRESHOLD = 8;

type Drag = {
  id: number;
  from: number;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
  rects: TokenRect[];
};

/**
 * Ordenar palabras: las fichas se mezclan una vez y se tocan para colocarlas o quitarlas. Las fichas
 * colocadas se pueden arrastrar (dedo o mouse) o mover con las flechas a otra posición.
 */
export function OrderExercise({ exercise, locked, onAnswer }: ExerciseProps<ExerciseOf<'order'>>) {
  const { composition } = useServices();
  const bank = useMemo<Token[]>(
    () =>
      shuffle([...exercise.en.split(' '), ...exercise.extraWords], composition.random).map(
        (word, id) => ({ word, id }),
      ),
    // Se mezcla una sola vez por ejercicio: el contenedor lo vuelve a montar con cada ejercicio nuevo.
    [exercise.id],
  );
  const [placed, setPlaced] = useState<Token[]>([]);
  const [dragging, setDragging] = useState<{ id: number; dx: number; dy: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const skipClick = useRef(false);
  const refocus = useRef<number | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const hintId = useId();

  // Tras mover con el teclado, el foco vuelve a la ficha movida.
  useEffect(() => {
    if (refocus.current === null) return;
    area.current?.querySelector<HTMLElement>(`[data-token-id="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [placed]);

  const update = (next: Token[]) => {
    setPlaced(next);
    onAnswer(next.length > 0 ? { type: 'order', words: next.map((x) => x.word) } : null);
  };
  const place = (token: Token) => {
    if (locked) return;
    composition.sound.play('click');
    void composition.speech.speak(token.word, { rate: 1.1 });
    update([...placed, token]);
  };
  const remove = (token: Token) => {
    if (locked) return;
    composition.sound.play('click');
    update(placed.filter((x) => x.id !== token.id));
  };
  const move = (from: number, to: number) => {
    if (to === from || to < 0 || to >= placed.length) return;
    composition.sound.play('click');
    update(moveItem(placed, from, to));
  };

  const endDrag = () => {
    drag.current = null;
    setDragging(null);
  };
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>, index: number, token: Token) => {
    skipClick.current = false;
    if (locked || e.button !== 0) return;
    drag.current = {
      id: token.id,
      from: index,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      rects: [],
    };
    // Captura desde el inicio: si el puntero sale de la ficha antes del umbral, igual llega el pointerup.
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    // Bloqueado o sin botón pulsado (se perdió el pointerup): el arrastre termina.
    if (locked || e.buttons === 0) {
      endDrag();
      return;
    }
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      d.active = true;
      // Se mide antes de mover la ficha: durante el arrastre solo cambia su `transform`.
      d.rects = Array.from(
        area.current?.querySelectorAll<HTMLElement>('[data-token-id]') ?? [],
        (el) => el.getBoundingClientRect(),
      );
    }
    setDragging({ id: d.id, dx, dy });
  };
  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    endDrag();
    if (!d.active || locked) return;
    // El click que sigue a un arrastre no debe quitar la ficha.
    skipClick.current = true;
    move(d.from, dropIndex(d.rects, e.clientX, e.clientY, d.from));
  };
  const onClick = (token: Token) => {
    if (skipClick.current) {
      skipClick.current = false;
      return;
    }
    remove(token);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number, token: Token) => {
    // Cualquier tecla (también Enter/Espacio) descarta un click pendiente de un arrastre anterior.
    skipClick.current = false;
    if (locked || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const to = index + (e.key === 'ArrowLeft' ? -1 : 1);
    if (to < 0 || to >= placed.length) return;
    refocus.current = token.id;
    move(index, to);
  };

  return (
    <>
      <p className={styles.prompt}>{exercise.es}</p>
      <div
        className={styles.answerArea}
        aria-label={t('lesson.answer.area')}
        data-testid="answer-area"
        ref={area}
      >
        {placed.map((token, index) => {
          const moving = dragging?.id === token.id ? dragging : null;
          return (
            <button
              key={token.id}
              type="button"
              data-token-id={token.id}
              className={`${styles.token} ${styles.placedToken} ${moving ? styles.tokenDragging : ''}`}
              style={
                moving ? { transform: `translate(${moving.dx}px, ${moving.dy}px)` } : undefined
              }
              disabled={locked}
              title={t('lesson.order.move.hint')}
              aria-describedby={hintId}
              onClick={() => onClick(token)}
              onKeyDown={(e) => onKeyDown(e, index, token)}
              onPointerDown={(e) => onPointerDown(e, index, token)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={endDrag}
            >
              {token.word}
            </button>
          );
        })}
      </div>
      <span id={hintId} className={styles.srOnly}>
        {t('lesson.order.move.hint')}
      </span>
      <div className={styles.bank} aria-label={t('lesson.word.bank')} data-testid="word-bank">
        {bank.map((token) => {
          const used = placed.some((x) => x.id === token.id);
          return (
            <button
              key={token.id}
              type="button"
              className={`${styles.token} ${used ? styles.tokenUsed : ''}`}
              disabled={locked || used}
              onClick={() => place(token)}
            >
              {token.word}
            </button>
          );
        })}
      </div>
    </>
  );
}
