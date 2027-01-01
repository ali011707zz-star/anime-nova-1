import { VirtualizedList } from "react-native";
import { installVirtualizedListMetricsGuard } from "./listMetricsPatchLogic.mjs";

// Runs once at module import time (before any FlatList / SectionList renders)
// to prevent React Native 0.81 RTL horizontal ListMetricsAggregator fatal crashes.
installVirtualizedListMetricsGuard(VirtualizedList);
