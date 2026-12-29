// Real terrain far beyond the playable massif: rg = slope, b = shadow, a = height in metres.
uniform highp sampler2D uFarMap;

/** World XZ to texture coordinates; the tiles are Mercator, so north-south is not linear. */
vec2 farUV(vec2 p) {
  float lon = FAR_LON + p.x / FAR_M_LON;
  float lat = radians(FAR_LAT - p.y / FAR_M_LAT);
  vec2 tile = vec2((lon + 180.0) / 360.0, (1.0 - log(tan(lat) + 1.0 / cos(lat)) / 3.14159265) * 0.5) * FAR_TILES;
  return (tile - FAR_ORIGIN) / FAR_COUNT;
}
