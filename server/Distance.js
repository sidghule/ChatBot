
export async function getRoadDistanceKm(source, destination) {
  try {
    console.log("Source is:",source,"Destination is:",destination);
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      `${source.lon},${source.lat};${destination.lon},${destination.lat}` +
      `?overview=false`;
    
    console.log("OSRM URL:", url);
    
    const res = await fetch(url);
    if (!res.ok) throw new Error(`OSRM failed: ${res.status}`);
    const data = await res.json();
    if (!data.routes?.length) throw new Error("No route found");
    return data.routes[0].distance / 1000;
  } catch (error) {
    console.error("Distance calculation error:", error);
    throw error;
  }
}
