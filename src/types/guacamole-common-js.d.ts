// guacamole-common-js ships no types; MERV uses a handful of its classes
// (src/ui/RemoteDesktop.tsx), loosely typed here.
declare module 'guacamole-common-js' {
  const Guacamole: any
  export default Guacamole
}
