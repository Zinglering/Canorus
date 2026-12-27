// The one pace every macro shares: how fast the view turns, how quickly a menu is clicked and how far ahead a walk looks.

export const BaseProfile = {
    getRotationSpeed: () => 360, // degrees a second; much slower and the Mining Bot gives up blocks it takes too long to face
    getGuiDelayTicks: () => 6,
    getPathLookahead: () => 5.6,
};
