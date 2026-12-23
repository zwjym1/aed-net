type Point = [number, number];
type Tags = Record<string, string>;
const features: {type: 'Feature'; properties: Tags; geometry: {type: string; coordinates: unknown}}[] = [];
const lonLat = ([x, z]: Point) => [120 + x / (111320 * Math.cos(Math.PI / 6)), 30 - z / 110540];
function polygon(properties: Tags, points: Point[]) {
  features.push({type: 'Feature', properties, geometry: {type: 'Polygon', coordinates: [[...points, points[0]].map(lonLat)]}});
}
function block(tags: Tags, x: number, z: number, w: number, d: number) {
  polygon(tags, [[x-w/2,z-d/2],[x-w/2,z+d/2],[x+w/2,z+d/2],[x+w/2,z-d/2]]);
}
function road(points: Point[], highway = 'residential') {
  features.push({type: 'Feature', properties: {highway}, geometry: {type: 'LineString', coordinates: points.map(lonLat)}});
}
for (const x of [-222,-98,98,222]) road([[x,-174],[x,174]]);
for (const z of [-174,-104,104,174]) road([[-222,z],[222,z]]);
road([[98,0],[222,0]]);
for (const x of [-98,98]) for (const z of [-104,104]) {
  features.push({type:'Feature', properties:{highway:'crossing'}, geometry:{type:'Point', coordinates:lonLat([x+10,z])}});
}
for (const [x,z,w,d,levels] of [
  [-158,-137,82,20,5],[-55,-135,54,22,6],[22,-135,68,22,5],[72,-139,18,38,4],
  [140,-139,52,21,6],[189,-139,18,38,5],[148,-78,68,18,4],[194,-58,17,58,4],
  [-162,140,76,19,3],[-54,137,51,18,3],[51,137,51,18,3],[159,139,83,19,4],
]) block({building:'university','building:levels':String(levels)},x,z,w,d);
const oval: Point[] = [];
for (const side of [1,-1]) for (let i=0;i<=32;i++) {
  const a = Math.PI*i/32;
  oval.push([-160+side*46.26*Math.cos(a), -side*(42.195+46.26*Math.sin(a))]);
}
polygon({leisure:'track',sport:'running'},oval);
block({leisure:'pitch',sport:'soccer'},-160,0,68,105);
for (const x of [130,166]) for (const z of [-49,-27]) block({leisure:'pitch',sport:'basketball'},x,z,30,17);
block({leisure:'park'},160,52,100,80);
polygon({natural:'water'},[[119,55],[119,69],[130,79],[153,75],[167,80],[184,73],[200,51],[196,32],[178,25],[158,41],[139,39]]);
for (const x of [-250,250]) block({natural:'wood'},x,0,32,352);
export const defaultCampusGeoJson = {type:'FeatureCollection', features} as const;
