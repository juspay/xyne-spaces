/**
 * Tells the mTLS certificate service about account status changes. Does nothing here and reports success; the
 * private build supplies its own file with the same export.
 */
class MtlsCertificateService {
  async deactivateUser(_userEmail: string): Promise<boolean> {
    return true;
  }

  async reactivateUser(_userEmail: string): Promise<boolean> {
    return true;
  }
}

export const mtlsCertificateService = new MtlsCertificateService();
