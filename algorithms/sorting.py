def merge_sort(items, key, reverse=False):
    """Return a stable sorted copy of items using merge sort."""
    if len(items) < 2:
        return list(items)

    middle = len(items) // 2
    left = merge_sort(items[:middle], key, reverse)
    right = merge_sort(items[middle:], key, reverse)
    result = []
    left_index = right_index = 0

    while left_index < len(left) and right_index < len(right):
        left_key = key(left[left_index])
        right_key = key(right[right_index])
        take_left = left_key >= right_key if reverse else left_key <= right_key
        if take_left:
            result.append(left[left_index])
            left_index += 1
        else:
            result.append(right[right_index])
            right_index += 1

    result.extend(left[left_index:])
    result.extend(right[right_index:])
    return result
