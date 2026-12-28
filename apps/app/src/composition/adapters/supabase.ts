import { createClient } from '@supabase/supabase-js';
import type {
  Auth,
  ClientVersionRemote,
  ContentRemote,
  DialogueAgent,
  ExamRemote,
  FeatureFlags,
  LeagueRemote,
  LevelPackRemote,
  NovaConsent,
  ProgressRemote,
  SummaryReviewer,
} from '@linguapop/domain';
import {
  createSupabaseAuth,
  unavailableAuth,
  type AuthClientLike,
  type GoogleOption,
  type NativeGoogleCredential,
  type SupabaseConfig,
} from './supabase-auth';
import {
  createSupabaseClientVersion,
  unavailableClientVersion,
  type ClientVersionClientLike,
} from './supabase-client-version';
import {
  createSupabaseContentRemote,
  unavailableContentRemote,
  type ContentClientLike,
} from './supabase-content-remote';
import {
  createSupabaseDialogueAgent,
  unavailableDialogueAgent,
  type FunctionsClientLike,
} from './supabase-dialogue-agent';
import { createSupabaseExam, unavailableExam, type ExamFunctionsClientLike } from './supabase-exam';
import {
  createSupabaseFeatureFlags,
  unavailableFeatureFlags,
  type FeatureFlagsClientLike,
} from './supabase-feature-flags';
import {
  createSupabaseLeagueRemote,
  unavailableLeagueRemote,
  type LeagueClientLike,
} from './supabase-league-remote';
import {
  createSupabaseLevelPackRemote,
  unavailableLevelPackRemote,
  type LevelPackClientLike,
} from './supabase-level-pack-remote';
import {
  createSupabaseNovaConsent,
  unavailableNovaConsent,
  type NovaConsentClientLike,
} from './supabase-nova-consent';
import {
  createSupabaseProgressRemote,
  unavailableRemote,
  type EventsClientLike,
} from './supabase-progress-remote';
import {
  createSupabaseSummaryReviewer,
  unavailableSummaryReviewer,
} from './supabase-summary-reviewer';

/** El selector nativo de Google del APK; el adaptador lo crea `createNativeGoogle`. */
export type NativeGoogle = () => Promise<NativeGoogleCredential>;

/**
 * Los servicios sobre Supabase comparten un solo cliente, para que la sesión de las cuentas sea la
 * misma con la que se envían los eventos. Sin URL y clave anónima, la app queda como invitado.
 */
export function createSupabaseServices(
  { url, anonKey }: SupabaseConfig,
  { google = true, nativeGoogle }: { google?: boolean; nativeGoogle?: NativeGoogle } = {},
): {
  auth: Auth;
  progressRemote: ProgressRemote;
  contentRemote: ContentRemote;
  leagueRemote: LeagueRemote;
  dialogueAgent: DialogueAgent;
  novaConsent: NovaConsent;
  summaryReviewer: SummaryReviewer;
  summaryConsent: NovaConsent;
  featureFlags: FeatureFlags;
  clientVersion: ClientVersionRemote;
  levelPackRemote: LevelPackRemote;
  exam: ExamRemote;
} {
  if (!url || !anonKey) {
    return {
      auth: unavailableAuth,
      progressRemote: unavailableRemote,
      contentRemote: unavailableContentRemote,
      leagueRemote: unavailableLeagueRemote,
      dialogueAgent: unavailableDialogueAgent,
      novaConsent: unavailableNovaConsent,
      summaryReviewer: unavailableSummaryReviewer,
      summaryConsent: unavailableNovaConsent,
      featureFlags: unavailableFeatureFlags,
      clientVersion: unavailableClientVersion,
      levelPackRemote: unavailableLevelPackRemote,
      exam: unavailableExam,
    };
  }
  const googleOption: GoogleOption | undefined = nativeGoogle
    ? { native: nativeGoogle }
    : google
      ? { redirectTo: () => `${window.location.origin}/perfil` }
      : undefined;
  const client = createClient(url, anonKey, {
    // Con Google en la web la sesión vuelve en la dirección (flujo PKCE) y el cliente la recoge sola.
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: google,
      flowType: google ? 'pkce' : 'implicit',
    },
  });
  return {
    auth: createSupabaseAuth(
      client.auth as unknown as AuthClientLike,
      () => client.rpc('delete_my_account'),
      googleOption,
    ),
    progressRemote: createSupabaseProgressRemote(client as unknown as EventsClientLike),
    contentRemote: createSupabaseContentRemote(client as unknown as ContentClientLike),
    leagueRemote: createSupabaseLeagueRemote(client as unknown as LeagueClientLike),
    dialogueAgent: createSupabaseDialogueAgent(client as unknown as FunctionsClientLike),
    novaConsent: createSupabaseNovaConsent(client as unknown as NovaConsentClientLike),
    summaryReviewer: createSupabaseSummaryReviewer(client as unknown as FunctionsClientLike),
    summaryConsent: createSupabaseNovaConsent(
      client as unknown as NovaConsentClientLike,
      'summary',
    ),
    featureFlags: createSupabaseFeatureFlags(client as unknown as FeatureFlagsClientLike),
    clientVersion: createSupabaseClientVersion(client as unknown as ClientVersionClientLike),
    levelPackRemote: createSupabaseLevelPackRemote(client as unknown as LevelPackClientLike),
    exam: createSupabaseExam(client as unknown as ExamFunctionsClientLike, url),
  };
}
