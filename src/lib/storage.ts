export type PersistentStorageStatus = 'granted' | 'denied' | 'unsupported';

export async function requestPersistentStorage(): Promise<PersistentStorageStatus> {
  if (typeof navigator === 'undefined') {
    return 'unsupported';
  }

  const storage = navigator.storage as Partial<StorageManager> | undefined;
  if (!storage || typeof storage.persisted !== 'function' || typeof storage.persist !== 'function') {
    return 'unsupported';
  }

  try {
    if (await storage.persisted()) {
      return 'granted';
    }

    return (await storage.persist()) ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}
