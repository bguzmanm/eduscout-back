export interface CandidateProfileSource {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  passwordHash?: string | null;
  authProvider?: string | null;
  cvFileName: string | null;
  cvMimeType: string | null;
  cvSizeBytes: number | null;
  cvStatus: string;
  cvUploadedAt: Date | null;
  notifyByEmail: boolean;
  notifyByTelegram: boolean;
  telegramChatId: string | null;
  emailVerifiedAt?: Date | null;
  emailSuppressedAt?: Date | null;
  digestFrequency?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Perfil público del postulante, compartido por login local, Google y Magic Link. */
export function toCandidateProfile(candidate: CandidateProfileSource) {
  return {
    id: candidate.id,
    name: candidate.name,
    email: candidate.email,
    phone: candidate.phone,
    emailVerified: Boolean(candidate.emailVerifiedAt),
    emailSuppressed: Boolean(candidate.emailSuppressedAt),
    digestFrequency:
      candidate.digestFrequency === 'weekly' ? 'weekly' : 'instant',
    authProvider: candidate.authProvider ?? 'local',
    hasPassword: Boolean(candidate.passwordHash),
    cv: {
      fileName: candidate.cvFileName,
      mimeType: candidate.cvMimeType,
      sizeBytes: candidate.cvSizeBytes,
      status: candidate.cvStatus,
      uploadedAt: candidate.cvUploadedAt,
    },
    notifications: {
      email: candidate.notifyByEmail,
      telegram: candidate.notifyByTelegram,
      telegramLinked: Boolean(candidate.telegramChatId),
    },
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}