/** Types for `cobalt.mjs`; see that file for what the fixture is and who reads it. */

import type {
  KeyType,
  MtModel,
  MtProvider,
  Placeholder,
  TranslationStatus,
} from '@locapush/shared';

export declare const COBALT_PROJECT_ID: string;

export declare const COBALT_PROJECT: {
  readonly name: string;
  readonly platform: 'flutter';
  readonly sourceLocale: string;
  readonly locales: string[];
  readonly rtlLocales: string[];
  readonly mtProviderChain: MtProvider[];
  readonly mtModel: MtModel;
  readonly autoRetranslateOutdated: boolean;
};

export declare const COBALT_USER: {
  readonly email: string;
  readonly displayName: string;
  readonly googleSub: string;
};

export interface CobaltKey {
  name: string;
  namespace: string;
  description: string;
  tags: string[];
  type: KeyType;
  placeholders: Placeholder[];
  translations: Record<string, string>;
  status: Record<string, TranslationStatus>;
}

export declare function cobaltKeys(stage: 1 | 2 | 3): CobaltKey[];

export declare const COBALT_STAGES: 3;
