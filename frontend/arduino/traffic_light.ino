#include <WiFi.h>
#include <WebServer.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <PCF8574.h>

// ============ CONFIG ============
const char* ssid     = "Rex";      // <--- CHANGE THIS
const char* password = "87654327"; // <--- CHANGE THIS

// I2C Relay Modules (First 8 relays at 0x20, Next 8 at 0x21)
PCF8574 relay1(0x20);
PCF8574 relay2(0x21);

// Relay Mapping for 4 Directions (0-indexed)
const int N_RED = 0; const int N_YEL = 1; const int N_GRN = 2;
const int S_RED = 3; const int S_YEL = 4; const int S_GRN = 5;
const int E_RED = 6; const int E_YEL = 7; const int E_GRN = 8;
const int W_RED = 9; const int W_YEL = 10; const int W_GRN = 11;

// State Variables
String mode = "fixed";
String emergencyDir = "";
int countdown = 0;
int fixedRed = 30;
int fixedYellow = 5;
int fixedGreen = 30;
int maxEmergencySec = 60;
unsigned long emergencyStart = 0;
unsigned long emergencyLastTick = 0;
int phase = 0;
unsigned long phaseStart = 0;

String lightN = "red";
String lightS = "red";
String lightE = "red";
String lightW = "red";

WebServer server(80);

// ============ HELPERS ============
// Relays are typically "Active LOW". LOW turns the relay ON, HIGH turns it OFF.
void writeRelay(int pin, bool on) {
  int state = on ? LOW : HIGH;
  if (pin < 8) relay1.write(pin, state);
  else         relay2.write(pin - 8, state);
}

void setDirection(String dir, String color) {
  dir.trim();
  dir.toUpperCase();
  color.trim();
  color.toLowerCase();

  int rPin = -1, yPin = -1, gPin = -1;
  if (dir == "N")      { rPin = N_RED; yPin = N_YEL; gPin = N_GRN; lightN = color; }
  else if (dir == "S") { rPin = S_RED; yPin = S_YEL; gPin = S_GRN; lightS = color; }
  else if (dir == "E") { rPin = E_RED; yPin = E_YEL; gPin = E_GRN; lightE = color; }
  else if (dir == "W") { rPin = W_RED; yPin = W_YEL; gPin = W_GRN; lightW = color; }
  else return;

  bool rOn = (color == "red");
  bool yOn = (color == "yellow");
  bool gOn = (color == "green");

  writeRelay(rPin, rOn);
  writeRelay(yPin, yOn);
  writeRelay(gPin, gOn);
}

void setAllDirections(String color) {
  setDirection("N", color);
  setDirection("S", color);
  setDirection("E", color);
  setDirection("W", color);
}

void startPhase(int newPhase) {
  phase = newPhase;
  phaseStart = millis();

  if (phase == 0) { // North & South Green, East & West Red
    setDirection("N", "green"); setDirection("S", "green");
    setDirection("E", "red");   setDirection("W", "red");
    countdown = fixedGreen;
  } else if (phase == 1) { // North & South Yellow, East & West Red
    setDirection("N", "yellow"); setDirection("S", "yellow");
    setDirection("E", "red");    setDirection("W", "red");
    countdown = fixedYellow;
  } else if (phase == 2) { // North & South Red, East & West Green
    setDirection("N", "red");   setDirection("S", "red");
    setDirection("E", "green"); setDirection("W", "green");
    countdown = fixedGreen;
  } else if (phase == 3) { // North & South Red, East & West Yellow
    setDirection("N", "red");    setDirection("S", "red");
    setDirection("E", "yellow"); setDirection("W", "yellow");
    countdown = fixedYellow;
  }
}

bool applyEmergency(String dir, int requestedDuration) {
  dir.trim();
  dir.toUpperCase();

  // Safety: set all 4 directions to Red first
  setAllDirections("red");

  if (dir == "N" || dir == "NORTH") {
    emergencyDir = "N";
    setDirection("N", "green");
  } else if (dir == "S" || dir == "SOUTH") {
    emergencyDir = "S";
    setDirection("S", "green");
  } else if (dir == "E" || dir == "EAST") {
    emergencyDir = "E";
    setDirection("E", "green");
  } else if (dir == "W" || dir == "WEST") {
    emergencyDir = "W";
    setDirection("W", "green");
  } else if (dir == "NS") {
    emergencyDir = "NS";
    setDirection("N", "green");
    setDirection("S", "green");
  } else if (dir == "EW") {
    emergencyDir = "EW";
    setDirection("E", "green");
    setDirection("W", "green");
  } else if (dir == "ALL_RED" || dir == "ALL" || dir == "ALLRED") {
    emergencyDir = "ALL_RED";
    // All 4 directions remain Red
  } else {
    return false;
  }

  int dur = (requestedDuration > 0) ? requestedDuration : maxEmergencySec;
  if (maxEmergencySec > 0 && dur > maxEmergencySec) dur = maxEmergencySec;
  if (dur < 1) dur = 60;

  mode = "emergency";
  emergencyStart = millis();
  emergencyLastTick = emergencyStart;
  countdown = dur;
  return true;
}

// ============ HTTP HANDLERS ============
void handleStatus() {
  StaticJsonDocument<384> doc;
  doc["mode"] = mode;
  doc["countdown"] = countdown;
  doc["phase"] = phase;
  doc["direction"] = emergencyDir;

  JsonObject lights = doc.createNestedObject("lights");
  lights["N"] = lightN;
  lights["S"] = lightS;
  lights["E"] = lightE;
  lights["W"] = lightW;

  String out;
  serializeJson(doc, out);
  server.send(200, "application/json", out);
}

void handleMode() {
  if (!server.hasArg("mode")) {
    server.send(400, "text/plain", "missing mode");
    return;
  }
  String m = server.arg("mode");
  m.trim();
  m.toLowerCase();

  if (m == "fixed") {
    emergencyDir = "";
    mode = "fixed";
    startPhase(0);
    server.send(200, "text/plain", "OK fixed");
  } else if (m == "emergency") {
    String dir = server.hasArg("dir") ? server.arg("dir") : "ALL_RED";
    int dur = server.hasArg("duration") ? server.arg("duration").toInt() : maxEmergencySec;
    if (!applyEmergency(dir, dur)) {
      server.send(400, "text/plain", "bad dir");
      return;
    }
    server.send(200, "text/plain", "OK emergency " + emergencyDir);
  } else if (m == "manual_red") {
    emergencyDir = "";
    mode = "manual_red";
    countdown = 0;
    setAllDirections("red");
    server.send(200, "text/plain", "OK manual_red");
  } else if (m == "manual_yellow") {
    emergencyDir = "";
    mode = "manual_yellow";
    countdown = 0;
    setAllDirections("yellow");
    server.send(200, "text/plain", "OK manual_yellow");
  } else if (m == "manual_green") {
    emergencyDir = "";
    mode = "manual_green";
    countdown = 0;
    setAllDirections("green");
    server.send(200, "text/plain", "OK manual_green");
  } else if (m == "manual") {
    emergencyDir = "";
    mode = "manual";
    countdown = 0;
    server.send(200, "text/plain", "OK manual");
  } else {
    server.send(400, "text/plain", "bad mode");
  }
}

void handleControl() {
  if (!server.hasArg("color")) {
    server.send(400, "text/plain", "missing color");
    return;
  }
  String color = server.arg("color");
  String dir = server.hasArg("dir") ? server.arg("dir") : "ALL";
  dir.trim();
  dir.toUpperCase();

  emergencyDir = "";
  mode = "manual";
  countdown = 0;
  if (dir == "ALL") setAllDirections(color);
  else setDirection(dir, color);

  server.send(200, "text/plain", "OK");
}

void handleConfig() {
  if (server.hasArg("red"))          fixedRed = server.arg("red").toInt();
  if (server.hasArg("yellow"))       fixedYellow = server.arg("yellow").toInt();
  if (server.hasArg("green"))        fixedGreen = server.arg("green").toInt();
  if (server.hasArg("maxEmergency")) maxEmergencySec = server.arg("maxEmergency").toInt();
  server.send(200, "text/plain", "OK config");
}

// ============ SETUP ============
void setup() {
  Serial.begin(115200);
  Wire.begin(21, 22); // Start I2C on GPIO 21 (SDA) and 22 (SCL)

  // Initialize Relays (set all OFF initially)
  relay1.begin();
  relay2.begin();
  for (int i = 0; i < 8; i++) {
    relay1.write(i, HIGH);
    relay2.write(i, HIGH);
  }

  WiFi.begin(ssid, password);
  Serial.print("Connecting WiFi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nESP32 IP: " + WiFi.localIP().toString());
  Serial.println("Copy this IP and paste it into server.js!");

  server.on("/status",  handleStatus);
  server.on("/control", handleControl);
  server.on("/mode",    handleMode);
  server.on("/config",  handleConfig);
  server.begin();

  startPhase(0); // Start in Phase 0 (North/South Green)
}

// ============ LOOP ============
void loop() {
  server.handleClient();
  unsigned long now = millis();

  if (mode == "fixed") {
    if (now - phaseStart >= 1000) {
      phaseStart = now;
      if (countdown > 0) countdown--;
      if (countdown == 0) startPhase((phase + 1) % 4);
    }
  } else if (mode == "emergency") {
    if (now - emergencyLastTick >= 1000) {
      emergencyLastTick = now;
      if (countdown > 0) countdown--;
      if (countdown <= 0) {
        emergencyDir = "";
        mode = "fixed";
        startPhase(0); // Auto return to normal
      }
    }
  }
}
