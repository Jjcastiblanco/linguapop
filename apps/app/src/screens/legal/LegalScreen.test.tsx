// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { es } from '../../i18n/es';
import { crearServicios, memoria, renderApp } from '../../test/helpers';
import {
  LEGAL_CONTACT_EMAIL,
  LEGAL_UPDATED,
  novaNotice,
  summaryNotice,
  privacyPolicy,
  termsOfService,
} from './legal-content';

async function abrir(ruta: string) {
  const services = await crearServicios({ storage: memoria().storage });
  return renderApp(services, ruta);
}

describe('contenido legal', () => {
  it('el correo de contacto es un correo real, no un marcador', () => {
    expect(LEGAL_CONTACT_EMAIL).toMatch(/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i);
  });

  it.each([
    ['privacidad', privacyPolicy],
    ['condiciones', termsOfService],
  ])('%s: título, introducción y secciones con texto, sin encabezados repetidos', (_, doc) => {
    expect(doc.title.trim()).not.toBe('');
    expect(doc.intro.trim()).not.toBe('');
    expect(doc.sections.length).toBeGreaterThan(0);
    const encabezados = doc.sections.map((s) => s.heading);
    expect(new Set(encabezados).size).toBe(encabezados.length);
    for (const s of doc.sections) {
      expect(s.paragraphs.length, s.heading).toBeGreaterThan(0);
      for (const p of s.paragraphs) expect(p.trim(), s.heading).not.toBe('');
    }
  });

  it('la política cubre lo que pide la Ley 1581: responsable, contacto, derechos, plazos y autoridad', () => {
    const texto = JSON.stringify(privacyPolicy);
    expect(texto).toContain('Ley 1581 de 2012');
    expect(texto).toContain('Responsable');
    expect(texto).toContain(LEGAL_CONTACT_EMAIL);
    expect(texto).toContain('10 días hábiles');
    expect(texto).toContain('15 días hábiles');
    expect(texto).toContain('Superintendencia de Industria y Comercio');
    expect(texto).toContain('Borrar cuenta');
  });

  it('el aviso de Nova y la política dicen quién procesa la charla, dónde y qué no se hace con ella', () => {
    for (const texto of [novaNotice, summaryNotice, privacyPolicy].map((x) => JSON.stringify(x))) {
      expect(texto).toMatch(/Cloudflare/);
      expect(texto).toMatch(/Estados Unidos u otros países/);
      expect(texto).toMatch(/entrenar modelos/);
      expect(texto).toMatch(/guarda después de responder/);
      expect(texto).toMatch(/datos personales ni sensibles/);
      expect(texto).toMatch(/puede equivocarse/);
      expect(texto).toMatch(/cuando quieras desde Perfil/);
      expect(texto).toMatch(/18 años o más/);
      expect(texto).toContain('Built with Llama');
    }
    // El botón de Perfil se llama como dice la política.
    expect(JSON.stringify(privacyPolicy)).toContain(`Perfil → ${es['account.nova']}`);
    expect(JSON.stringify(privacyPolicy)).toContain(`Perfil → ${es['account.summary']}`);
  });

  it('las condiciones remiten a la política y tienen contacto', () => {
    const texto = JSON.stringify(termsOfService);
    expect(texto).toContain('Política de privacidad');
    expect(texto).toContain(LEGAL_CONTACT_EMAIL);
  });
});

describe('pantallas legales', () => {
  it('la política se abre por enlace directo, sin cuenta', async () => {
    await abrir('/privacidad');
    expect(
      await screen.findByRole('heading', { level: 1, name: privacyPolicy.title }),
    ).toBeInTheDocument();
    expect(screen.getByText(`Última actualización: ${LEGAL_UPDATED}`)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Navegación principal' })).toBeNull();
  });

  it('las condiciones se abren por enlace directo', async () => {
    await abrir('/terminos');
    expect(
      await screen.findByRole('heading', { level: 1, name: termsOfService.title }),
    ).toBeInTheDocument();
  });

  it('al cerrar tras entrar directo lleva a Aprender', async () => {
    const { router } = await abrir('/privacidad');
    await userEvent.click(await screen.findByRole('button', { name: 'Cerrar' }));
    expect(router.state.location.pathname).toBe('/aprender');
  });

  it('desde Perfil se abren los dos documentos y cerrar vuelve a Perfil', async () => {
    const { router } = await abrir('/perfil');
    const pie = await screen.findByRole('navigation', { name: 'Documentos legales' });
    await userEvent.click(screen.getAllByRole('link', { name: 'Política de privacidad' }).at(-1)!);
    expect(router.state.location.pathname).toBe('/privacidad');
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(router.state.location.pathname).toBe('/perfil');

    expect(pie).toBeTruthy();
    await userEvent.click(
      (await screen.findAllByRole('link', { name: 'Condiciones de uso' })).at(-1)!,
    );
    expect(router.state.location.pathname).toBe('/terminos');
  });
});
