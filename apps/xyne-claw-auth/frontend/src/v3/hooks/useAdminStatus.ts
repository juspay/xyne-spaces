import { createContext, useContext } from "react";

export interface AdminStatusContextValue {
  isAgentAdmin: boolean;
  isAdminLoading: boolean;
  /** CLAW_ADMIN or the narrower SEARCH_EVAL_ACCESS role — see backend hasSearchEvalAccess(). */
  hasSearchEvalAccess: boolean;
  /** Org admin (trust level): members, connectors, org credentials. */
  isOrgAdmin: boolean;
}

export const AdminStatusContext = createContext<AdminStatusContextValue>({
  isAgentAdmin: false,
  isAdminLoading: true,
  hasSearchEvalAccess: false,
  isOrgAdmin: false,
});

export function useAdminStatus(): AdminStatusContextValue {
  return useContext(AdminStatusContext);
}
