"""Measure matching screen-space features between a CS2 reference and a browser frame."""
import argparse

import cv2
import numpy as np


def features(frame, sift):
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    keys, descriptors = sift.detectAndCompute(gray, None)
    if descriptors is None or len(descriptors) < 2:
        raise ValueError('Too few image features')
    normalized = descriptors / (descriptors.sum(axis=1, keepdims=True) + 1e-10)
    return keys, np.sqrt(normalized)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', help='Game thumbnail at the same aspect ratio')
    parser.add_argument('render', help='Uncropped browser frame from the same camera')
    args = parser.parse_args()
    reference = cv2.imread(args.reference)
    frame = cv2.imread(args.render)
    if reference is None or frame is None:
        parser.error('Could not read one of the input images')
    height, width = frame.shape[:2]
    reference = cv2.resize(reference, (width, height), interpolation=cv2.INTER_AREA)
    sift = cv2.SIFT_create(nfeatures=6000)
    source_keys, source = features(frame, sift)
    target_keys, target = features(reference, sift)
    pairs = cv2.BFMatcher().knnMatch(source, target, k=2)
    matches = [first for first, second in pairs if first.distance < 0.77 * second.distance]
    if len(matches) < 4:
        parser.error('Too few matching features to establish a common camera')
    start = np.float32([source_keys[m.queryIdx].pt for m in matches])
    end = np.float32([target_keys[m.trainIdx].pt for m in matches])
    _, mask = cv2.findHomography(start, end, cv2.RANSAC, 3.0)
    if mask is None or not mask.any():
        parser.error('No consistent feature matches')
    # A homography selects inliers. The distances below are in the unwarped frames.
    offsets = np.linalg.norm((start - end)[mask.ravel().astype(bool)], axis=1)
    median, p90 = np.percentile(offsets, [50, 90])
    print(f'{width}×{height}  inliers={len(offsets)}  median={median:.2f} px  p90={p90:.2f} px')


if __name__ == '__main__':
    main()
