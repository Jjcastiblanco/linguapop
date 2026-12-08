import { describe, expect, it } from 'vitest';
import { dropIndex, moveItem, type TokenRect } from './order-drag';

/** Fichas de 40×30 px con 10 px de separación; `fila` empieza en 0. */
const ficha = (columna: number, fila = 0): TokenRect => ({
  left: columna * 50,
  right: columna * 50 + 40,
  top: fila * 40,
  bottom: fila * 40 + 30,
});

describe('moveItem', () => {
  it('mueve hacia atrás y hacia adelante sin tocar la lista original', () => {
    const lista = ['I', 'to', 'go'];
    expect(moveItem(lista, 2, 1)).toEqual(['I', 'go', 'to']);
    expect(moveItem(lista, 0, 2)).toEqual(['to', 'go', 'I']);
    expect(lista).toEqual(['I', 'to', 'go']);
  });

  it('el mismo lugar o un índice fuera de la lista no cambian nada', () => {
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, 9)).toEqual(['b', 'c', 'a']);
  });
});

describe('dropIndex', () => {
  const unaFila = [ficha(0), ficha(1), ficha(2)]; // [I][to][go]

  it('en la misma fila: antes de la ficha cuyo centro queda a la derecha', () => {
    // `go` (2) soltada sobre la mitad izquierda de `to` (centro 70).
    expect(dropIndex(unaFila, 55, 15, 2)).toBe(1);
    expect(moveItem(['I', 'to', 'go'], 2, dropIndex(unaFila, 55, 15, 2))).toEqual([
      'I',
      'go',
      'to',
    ]);
    // Antes de la primera.
    expect(dropIndex(unaFila, 5, 15, 2)).toBe(0);
  });

  it('a la derecha de todo va al final', () => {
    expect(dropIndex(unaFila, 140, 15, 0)).toBe(2);
  });

  it('un poco por encima de la primera fila cuenta como esa fila', () => {
    expect(dropIndex(unaFila, 140, -5, 2)).toBe(2);
    expect(dropIndex(unaFila, 55, -5, 2)).toBe(1);
  });

  it('soltar en el mismo lugar no cambia la posición', () => {
    expect(dropIndex(unaFila, 70, 15, 1)).toBe(1);
    expect(dropIndex(unaFila, 20, 15, 0)).toBe(0);
  });

  it('soltar lejos del área deja la ficha donde estaba', () => {
    expect(dropIndex(unaFila, 70, 300, 0)).toBe(0);
    expect(dropIndex(unaFila, -100, 15, 2)).toBe(2);
    expect(dropIndex([], 0, 0, 0)).toBe(0);
  });

  describe('con dos filas', () => {
    // Fila 0: [a][b][c]  Fila 1: [d][e]
    const dosFilas = [ficha(0), ficha(1), ficha(2), ficha(0, 1), ficha(1, 1)];

    it('a otra fila: antes de la ficha de esa fila', () => {
      // `a` soltada al principio de la fila 2 → queda antes de `d` (índice 2 sin `a`).
      expect(dropIndex(dosFilas, 5, 55, 0)).toBe(2);
      // `e` soltada entre `a` y `b` de la fila 1.
      expect(dropIndex(dosFilas, 45, 15, 4)).toBe(1);
    });

    it('al final de una fila con más filas abajo queda antes de la siguiente fila', () => {
      expect(dropIndex(dosFilas, 150, 15, 4)).toBe(3);
    });

    it('entre filas cuenta como el principio de la fila de abajo', () => {
      expect(dropIndex(dosFilas, 70, 35, 0)).toBe(2);
    });

    it('bajo la última fila va al final', () => {
      expect(dropIndex(dosFilas, 5, 80, 0)).toBe(4);
    });
  });
});
