import { createContext, useContext } from 'react';

/**
 * Whether the old UI offers its way back to the redesign ("New interface").
 *
 * True only on the `legacy` root of a build whose flag is on: there the redesign is what `/` serves.
 * In a rollback build (`VITE_UI_V2=false`) `/` is the old UI too, so the link would lead nowhere new
 * and is not drawn. Outside `App` (component tests) it is false.
 */
export const NewInterfaceContext = createContext(false);

export function useNewInterfaceOffered(): boolean {
  return useContext(NewInterfaceContext);
}
