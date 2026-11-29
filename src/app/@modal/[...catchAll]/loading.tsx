// The modal slot is rendered on every navigation. Without a loading boundary here it has to
// be fetched from the server before *any* route can be shown, which blocks instant navigation.
export default function Loading() {
  return null;
}
