'use strict';
/**
 * Weapon filtering for the weapon_discharge trigger.
 *
 * Client detection uses IsPedShooting (firearms only). The server-side
 * complement listens to OneSync's weaponDamageEvent, which also fires for
 * melee hits, vehicle impacts etc. — so the server ignores the non-firearm
 * damage sources below plus the admin's excludedWeapons list.
 */

const { joaat } = require('../lib/util');

const STUN_GUNS = ['WEAPON_STUNGUN', 'WEAPON_STUNGUN_MP'];

const NON_FIREARMS = [
  // melee
  'WEAPON_UNARMED', 'WEAPON_DAGGER', 'WEAPON_BAT', 'WEAPON_BOTTLE', 'WEAPON_CROWBAR', 'WEAPON_FLASHLIGHT',
  'WEAPON_GOLFCLUB', 'WEAPON_HAMMER', 'WEAPON_HATCHET', 'WEAPON_KNUCKLE', 'WEAPON_KNIFE', 'WEAPON_MACHETE',
  'WEAPON_SWITCHBLADE', 'WEAPON_NIGHTSTICK', 'WEAPON_WRENCH', 'WEAPON_BATTLEAXE', 'WEAPON_POOLCUE',
  'WEAPON_STONE_HATCHET', 'WEAPON_CANDYCANE',
  // thrown / misc
  'WEAPON_SNOWBALL', 'WEAPON_BALL', 'WEAPON_FLARE', 'WEAPON_SMOKEGRENADE', 'WEAPON_BZGAS',
  'WEAPON_FIREEXTINGUISHER', 'WEAPON_PETROLCAN', 'WEAPON_HAZARDCAN', 'WEAPON_FERTILIZERCAN',
  // environmental damage types reported as "weapons"
  'WEAPON_RUN_OVER_BY_CAR', 'WEAPON_RAMMED_BY_CAR', 'WEAPON_FALL', 'WEAPON_DROWNING',
  'WEAPON_DROWNING_IN_VEHICLE', 'WEAPON_BLEEDING', 'WEAPON_ELECTRIC_FENCE', 'WEAPON_EXPLOSION', 'WEAPON_FIRE',
  'WEAPON_HELI_CRASH', 'WEAPON_EXHAUSTION', 'WEAPON_BARBED_WIRE', 'WEAPON_ANIMAL', 'WEAPON_COUGAR',
  'VEHICLE_WEAPON_ROTORS', 'WEAPON_HIT_BY_WATER_CANNON',
];

const toHash = (w) => (typeof w === 'number' ? (w | 0) : joaat(w));

/**
 * @param {object} trigger  normalised weapon_discharge trigger config
 */
function createWeaponFilter(trigger) {
  const excluded = new Set((trigger.excludedWeapons || []).map(toHash));
  if (!trigger.includeStunGun) for (const s of STUN_GUNS) excluded.add(joaat(s));
  const nonFirearm = new Set(NON_FIREARMS.map(joaat));
  return {
    /** Weapon reported by the client (hash number or name). */
    clientAllowed(weapon) {
      if (weapon === undefined || weapon === null) return true; // detector could not read it
      if (typeof weapon !== 'number' && typeof weapon !== 'string') return false;
      return !excluded.has(toHash(weapon));
    },
    /** Weapon hash from weaponDamageEvent. */
    serverAllowed(hash) {
      if (typeof hash !== 'number') return false;
      const h = hash | 0;
      return !excluded.has(h) && !nonFirearm.has(h);
    },
  };
}

module.exports = { createWeaponFilter, NON_FIREARMS, STUN_GUNS };
