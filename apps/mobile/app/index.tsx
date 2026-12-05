import { StyleSheet, Text, View } from "react-native";
import { getBootstrapSyncInfo } from "../src/lib/sync-info";

export default function HomeScreen() {
  const info = getBootstrapSyncInfo();

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Expense Tracker (Offline-first)</Text>
      <Text style={styles.subtitle}>
        sync-core v{info.syncCoreVersion} · entities: {info.entities.join(", ")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  title: {
    fontSize: 20,
    fontWeight: "600",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    textAlign: "center",
  },
});
