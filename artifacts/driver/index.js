// The app's first file. Android starts the app without a screen when it restarted it by itself while the driver is
// on duty (after an update, or when the phone was short of memory). The router loads a page only with a screen, so
// the location task comes first, here: otherwise every position waits until the driver opens the app.
import "./lib/location-task";
import "expo-router/entry";
