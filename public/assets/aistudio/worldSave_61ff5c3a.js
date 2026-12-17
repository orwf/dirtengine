export class WorldSave {
  constructor(key = 'dirtworks-world-v1') {
    this.key = key;
  }

  save(terrain, water, vehicles) {
    const payload = {
      version: 1,
      savedAt: Date.now(),
      terrain: terrain.serialize(),
      water: water.serialize(),
      vehicles: vehicles ? vehicles.serialize() : null,
    };
    localStorage.setItem(this.key, JSON.stringify(payload));
    return payload;
  }

  load(terrain, water, vehicles) {
    const raw = localStorage.getItem(this.key);
    if (!raw) return false;
    try {
      const payload = JSON.parse(raw);
      if (payload.version !== 1) return false;
      const terrainLoaded = terrain.deserialize(payload.terrain);
      const waterLoaded = water.deserialize(payload.water);
      const vehiclesLoaded = !payload.vehicles || !vehicles || vehicles.deserialize(payload.vehicles);
      return terrainLoaded && waterLoaded && vehiclesLoaded;
    } catch (error) {
      console.error('Unable to load saved world', error);
      return false;
    }
  }

  clear() {
    localStorage.removeItem(this.key);
  }
}
