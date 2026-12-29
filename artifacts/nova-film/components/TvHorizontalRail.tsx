import React from "react";
import {
  FlatList,
  I18nManager,
  ScrollView,
  type FlatListProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  useTvHorizontalRailFocus,
  type TvHorizontalRailFocusProps,
} from "@/utils/tv";

type TvHorizontalRailProps<T> = {
  tvMode: boolean;
  tvEnabled?: boolean;
  maxTvItems?: number;
  rtl?: boolean;
  data: T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (info: {
    item: T;
    index: number;
    tvRailFocusProps?: TvHorizontalRailFocusProps;
  }) => React.ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  tvScrollRef?: React.RefObject<ScrollView | null>;
  flatListRef?: React.RefObject<FlatList<T> | null>;
  flatListProps?: Omit<
    FlatListProps<T>,
    "data" | "horizontal" | "keyExtractor" | "renderItem" | "contentContainerStyle"
  >;
};

/**
 * Renders a non-virtualized horizontal ScrollView on TV (all cards up to
 * maxTvItems mounted upfront + explicit nextFocusLeft/nextFocusRight handles)
 * so Android D-pad navigation is instantaneous (0ms) and never hits the
 * virtualized FlatList blind-scroll stall. On phones/tablets, delegates to the
 * standard virtualized FlatList unchanged.
 */
export function TvHorizontalRail<T>({
  tvMode,
  tvEnabled = true,
  maxTvItems = 14,
  rtl = I18nManager.isRTL,
  data,
  keyExtractor,
  renderItem,
  contentContainerStyle,
  tvScrollRef,
  flatListRef,
  flatListProps,
}: TvHorizontalRailProps<T>) {
  const railFocus = useTvHorizontalRailFocus(tvMode && tvEnabled);
  const tvData = React.useMemo(
    () => (tvMode ? data.slice(0, maxTvItems) : data),
    [data, tvMode, maxTvItems],
  );

  if (tvMode) {
    return (
      <ScrollView
        ref={tvScrollRef}
        horizontal
        focusable={false}
        removeClippedSubviews={false}
        showsHorizontalScrollIndicator={false}
        nestedScrollEnabled
        contentContainerStyle={[contentContainerStyle, { paddingVertical: 10 }]}
      >
        {tvData.map((item, index) => (
          <React.Fragment key={keyExtractor(item, index)}>
            {renderItem({
              item,
              index,
              tvRailFocusProps: railFocus.getProps(index, tvData.length, rtl),
            })}
          </React.Fragment>
        ))}
      </ScrollView>
    );
  }

  return (
    <FlatList
      ref={flatListRef}
      data={data}
      horizontal
      keyExtractor={keyExtractor}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={contentContainerStyle}
      renderItem={({ item, index }) => <>{renderItem({ item, index })}</>}
      {...flatListProps}
    />
  );
}
