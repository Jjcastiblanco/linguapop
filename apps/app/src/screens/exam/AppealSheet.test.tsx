// @vitest-environment jsdom
import { APPEAL_REASON_MAX, type ExamAiSkill, type ExamStatus } from '@linguapop/domain';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { unavailableExam } from '../../composition/adapters/supabase-exam';
import { AppProvider } from '../../composition/context';
import { crearServicios, memoria } from '../../test/helpers';
import { AppealSheet } from './AppealSheet';

const estado = { appeals: [] } as unknown as ExamStatus;

async function abrir(skills: ExamAiSkill[]) {
  const appeal = vi.fn(async () => estado);
  const services = await crearServicios({
    storage: memoria().storage,
    exam: { ...unavailableExam, appeal },
  });
  const onSent = vi.fn();
  const onClose = vi.fn();
  render(
    <AppProvider services={services}>
      <AppealSheet attemptId="i" skills={skills} onClose={onClose} onSent={onSent} />
    </AppProvider>,
  );
  const escribir = (value: string) =>
    fireEvent.change(screen.getByRole('textbox'), { target: { value } });
  return { appeal, onSent, onClose, escribir, services };
}
const enviar = () => screen.getByRole('button', { name: 'Enviar' });

describe('hoja de apelación', () => {
  it('con una sola habilidad ya viene elegida; se pueden pedir las dos', async () => {
    const { appeal, onSent, escribir } = await abrir(['write', 'speak']);
    for (const caja of screen.getAllByRole('checkbox')) {
      expect(caja).not.toBeChecked();
      await userEvent.click(caja);
    }
    escribir('diez letras');
    await userEvent.click(enviar());
    expect(appeal).toHaveBeenCalledWith('i', ['write', 'speak'], 'diez letras');
    expect(onSent).toHaveBeenCalledWith(estado);
  });

  it('la razón va de 10 a 500 caracteres, sin contar los espacios de los extremos', async () => {
    const { escribir } = await abrir(['speak']);
    expect(screen.getByRole('checkbox', { name: 'Habla' })).toBeChecked();
    escribir('   nueve let   ');
    expect(enviar()).toBeDisabled();
    escribir('diez letra');
    expect(enviar()).toBeEnabled();
    // Un emoji es un carácter, como en el servidor.
    escribir('😀'.repeat(APPEAL_REASON_MAX));
    expect(enviar()).toBeEnabled();
    escribir('x'.repeat(APPEAL_REASON_MAX + 1));
    expect(enviar()).toBeDisabled();
    expect(screen.getByText('501 de 500 caracteres (mínimo 10)')).toBeInTheDocument();
  });

  it('sin conexión lo dice y no deja enviar', async () => {
    const { escribir, services } = await abrir(['speak']);
    escribir('diez letras');
    services.connectivity.setState({ online: false });
    expect(await screen.findByRole('alert')).toHaveTextContent('Necesitas conexión para esto');
    expect(enviar()).toBeDisabled();
  });
});
