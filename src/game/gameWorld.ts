
export interface GameWorldHost {
    map: any;
    water: any;
    weather: any;
    time: any;
    camera: any;
    tileSize: number;
    mapSize: number;
    updateMap: () => void;
    updateWater: () => void;
    updateWeather: () => void;
    updateTime: () => void;
}

export function updateWater(game: GameWorldHost): void {
    // Implementation of updateWater
    if (game.water) {
        game.water.update();
    }
}

export function onTileSwap(game: GameWorldHost, tile: any): void {
    // Implementation of onTileSwap
    if (game.map) {
        game.map.onTileSwap(tile);
    }
}

export function recoverInvalidState(game: GameWorldHost): void {
    // Implementation of recoverInvalidState
    if (game.map) {
        game.map.recoverInvalidState();
    }
}

export function resetToDry(game: GameWorldHost): void {
    // Implementation of resetToDry
    if (game.water) {
        game.water.resetToDry();
    }
}

export function recentreWorld(game: GameWorldHost): void {
    // Implementation of recentreWorld
    if (game.camera) {
        game.camera.recentreWorld(game.mapSize, game.tileSize);
    }
}

export function cycleWeather(game: GameWorldHost): void {
    // Implementation of cycleWeather
    if (game.weather) {
        game.weather.cycle();
    }
}

export function cycleTime(game: GameWorldHost): void {
    // Implementation of cycleTime
    if (game.time) {
        game.time.cycle();
    }
}
