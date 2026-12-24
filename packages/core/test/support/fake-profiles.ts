import type { PlatformProfile, ProfileCache } from '../../src/index.js';

/** Keeps profiles in memory, by the rules of `ProfileCache`. */
export function fakeProfiles(): ProfileCache & { all: () => PlatformProfile[] } {
  let known: PlatformProfile[] = [];
  return {
    all: () => known,
    findByHandle: async (_platform, handle) =>
      known.find((profile) => profile.handle === handle) ?? null,
    findByIds: async (_platform, ids) =>
      known.filter((profile) => ids.includes(profile.platformUserId)),
    async save(_platform, profiles) {
      const isReplaced = (old: PlatformProfile) =>
        profiles.some(
          (profile) =>
            profile.platformUserId === old.platformUserId || profile.handle === old.handle,
        );
      known = [...known.filter((profile) => !isReplaced(profile)), ...profiles];
    },
  };
}
