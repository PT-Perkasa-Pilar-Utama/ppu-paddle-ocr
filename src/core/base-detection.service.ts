// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession, Tensor } from "onnxruntime-common";
import { DEFAULT_DEBUGGING_OPTIONS, DEFAULT_DETECTION_OPTIONS } from "../constants.js";
import type { Box, DebuggingOptions, DetectionOptions, ProcessingEngine } from "../interface.js";
import type { CoreCanvas, PlatformProvider } from "./platform.js";
import {
  calculateResizeDimensions,
  extractBoxesFromContours,
  extractBoxesFromRegions,
  inReadingOrder,
  resolveMaxSideLength,
} from "./detection/box-geometry.js";
import type { DetectedLine } from "./detection/box-geometry.js";
import { imageToTensor, tensorToCanvas } from "./detection/image-tensor.js";

/**
 * Result of preprocessing an image for text detection.
 *
 * Contains the normalized float tensor, dimensions, and scale factors
 * needed to map detection output back to original image coordinates.
 */
export type PreprocessDetectionResult = {
  /** Normalized float tensor (CHW layout, 3 channels). */
  tensor: Float32Array;
  /** Width of the padded/resized tensor in pixels. */
  width: number;
  /** Height of the padded/resized tensor in pixels. */
  height: number;
  /** Scale factor applied during resize (`resized / original`). */
  resizeRatio: number;
  /** Original image width before preprocessing. */
  originalWidth: number;
  /** Original image height before preprocessing. */
  originalHeight: number;
};

/**
 * Service for detecting text regions in images
 */
export class BaseDetectionService {
  protected readonly options: DetectionOptions;
  protected readonly debugging: DebuggingOptions;
  protected readonly session: InferenceSession;
  protected readonly platform: PlatformProvider;
  protected readonly engine: ProcessingEngine;

  private lastDetectionCanvas: CoreCanvas | null = null;

  constructor(
    platform: PlatformProvider,
    session: InferenceSession,
    options: Partial<DetectionOptions> = {},
    debugging: Partial<DebuggingOptions> = {},
    engine: ProcessingEngine = "opencv"
  ) {
    this.platform = platform;
    this.session = session;

    this.options = { ...DEFAULT_DETECTION_OPTIONS, ...options };
    this.debugging = { ...DEFAULT_DEBUGGING_OPTIONS, ...debugging };

    if (engine === "opencv" && !this.platform.imageProcessor) {
      this.engine = "canvas-native";
    } else {
      this.engine = engine;
    }
  }

  /**
   * Logs a message if verbose debugging is enabled
   */
  protected log(message: string): void {
    if (this.debugging.verbose) {
      console.log(`[DetectionService] ${message}`);
    }
  }

  /**
   * Main method to run text detection on an image
   * @param image ArrayBuffer of the image or platform-specific Canvas
   */
  async run(image: ArrayBuffer | CoreCanvas): Promise<Box[]> {
    return (await this.runLines(image)).map(({ box }) => box);
  }

  /**
   * Detects text lines, in reading order, each with the direction decided on
   * its box before padding.
   */
  async runLines(image: ArrayBuffer | CoreCanvas): Promise<DetectedLine[]> {
    this.log("Starting text detection process");

    try {
      let canvasToProcess: CoreCanvas;
      if (this.platform.isCanvas(image)) {
        canvasToProcess = image;
      } else if (this.engine === "opencv" && this.platform.imageProcessor) {
        canvasToProcess = await this.platform.imageProcessor.prepareCanvas(image);
      } else {
        canvasToProcess = await this.platform.canvas.prepareCanvas(image);
      }

      const input = await this.preprocessDetection(canvasToProcess);
      const detection = await this.runInference(input.tensor, input.width, input.height);

      if (!detection) {
        console.error("Text detection failed (output tensor is null)");
        return [];
      }

      // The detector finds boxes bottom to top; callers get them in reading order.
      const lines = inReadingOrder(this.postprocessDetection(detection, input));
      const detectedBoxes = lines.map(({ box }) => box);

      if (this.debugging.debug && this.debugging.debugFolder && this.lastDetectionCanvas) {
        // A debug dump is an observation, not a step: a read-only filesystem or
        // a full disk must not turn a successful detection into zero boxes.
        try {
          await this.debugDetectionCanvas(this.lastDetectionCanvas, input.width, input.height);
          await this.debugDetectedBoxes(canvasToProcess, detectedBoxes);
        } catch (error) {
          this.log(`Debug dump failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      this.log(`Detected ${detectedBoxes.length} text boxes in image`);

      return lines;
    } catch (error) {
      console.error(
        "Error during text detection:",
        error instanceof Error ? error.message : String(error)
      );
      return [];
    }
  }

  /**
   * Preprocess an image for text detection
   */
  private async preprocessDetection(canvas: CoreCanvas): Promise<PreprocessDetectionResult> {
    const { width: originalWidth, height: originalHeight } = canvas;

    const maxSideLength = resolveMaxSideLength(
      this.options.maxSideLength ?? "auto",
      Math.max(originalWidth, originalHeight)
    );
    const {
      width: resizeW,
      height: resizeH,
      ratio: resizeRatio,
    } = calculateResizeDimensions(originalWidth, originalHeight, maxSideLength);

    const width = Math.ceil(resizeW / 32) * 32;
    const height = Math.ceil(resizeH / 32) * 32;

    const paddedCanvas = this.platform.createCanvas(width, height);
    const paddedCtx = paddedCanvas.getContext("2d");
    paddedCtx.drawImage(canvas, 0, 0, originalWidth, originalHeight, 0, 0, resizeW, resizeH);

    const mean = this.options.mean ?? [0.485, 0.456, 0.406];
    const stdDeviation = this.options.stdDeviation ?? [0.229, 0.224, 0.225];
    const tensor = imageToTensor(paddedCanvas, width, height, mean, stdDeviation);

    this.log(
      `Detection preprocessed: original(${originalWidth}x${originalHeight}), ` +
        `model_input(${width}x${height}), resize_ratio: ${resizeRatio.toFixed(
          4
        )}, engine: ${this.engine}`
    );

    return { tensor, width, height, resizeRatio, originalWidth, originalHeight };
  }

  /**
   * Run the detection model inference
   */
  private async runInference(
    tensor: Float32Array,
    width: number,
    height: number
  ): Promise<Float32Array | null> {
    let inputTensor: Tensor | undefined;
    try {
      this.log("Running detection inference...");

      inputTensor = new this.platform.ort.Tensor("float32", tensor, [1, 3, height, width]);

      const feeds = { x: inputTensor };
      const results = await this.session.run(feeds);
      const outputTensor = results[this.session.outputNames[0] || "sigmoid_0.tmp_0"];

      this.log("Detection inference complete!");

      if (!outputTensor) {
        console.error(
          `Output tensor ${this.session.outputNames[0]} not found in detection results`
        );
        return null;
      }

      // SAFETY: the detection head is declared float32, so ORT hands back a
      // Float32Array; a model exported at another precision would fail session
      // creation before reaching here.
      return outputTensor.data as Float32Array;
    } catch (error) {
      console.error(
        "Error during model inference:",
        error instanceof Error ? error.message : String(error)
      );
      throw error;
    } finally {
      inputTensor?.dispose();
    }
  }

  /**
   * Process detection results to extract bounding boxes
   */
  private postprocessDetection(
    detection: Float32Array,
    input: PreprocessDetectionResult,
    minBoxAreaOnPadded: number = this.options.minimumAreaThreshold ?? 50,
    paddingVertical: number = this.options.paddingVertical || 0.4,
    paddingHorizontal: number = this.options.paddingHorizontal || 0.6
  ): DetectedLine[] {
    this.log("Post-processing detection results...");

    const { width, height, resizeRatio, originalWidth, originalHeight } = input;

    if (this.engine === "opencv" && this.platform.imageProcessor) {
      // The contour pass consumes the probability map as pixels; the canvas
      // form is only materialized when a debug dump is requested.
      this.lastDetectionCanvas =
        this.debugging.debug && this.debugging.debugFolder
          ? tensorToCanvas(detection, width, height, this.platform.createCanvas.bind(this.platform))
          : null;
      return this.postprocessWithOpenCV(
        detection,
        width,
        height,
        resizeRatio,
        originalWidth,
        originalHeight,
        minBoxAreaOnPadded,
        paddingVertical,
        paddingHorizontal
      );
    }

    const canvas = tensorToCanvas(
      detection,
      width,
      height,
      this.platform.createCanvas.bind(this.platform)
    );
    this.lastDetectionCanvas = canvas;

    return this.postprocessWithCanvasNative(
      canvas,
      resizeRatio,
      originalWidth,
      originalHeight,
      minBoxAreaOnPadded,
      paddingVertical,
      paddingHorizontal
    );
  }

  /**
   * Post-process detection using OpenCV contours (v4-compatible, more accurate)
   */
  private postprocessWithOpenCV(
    detection: Float32Array,
    width: number,
    height: number,
    resizeRatio: number,
    originalWidth: number,
    originalHeight: number,
    minBoxAreaOnPadded: number,
    paddingVertical: number,
    paddingHorizontal: number
  ): DetectedLine[] {
    // SAFETY: this method only runs on the opencv branch of
    // postprocessDetection, which tests platform.imageProcessor first.
    const ip = this.platform.imageProcessor as NonNullable<typeof this.platform.imageProcessor>;
    // Build the single-channel mat straight from the probability map: the
    // previous path (probability map -> RGBA canvas -> grayscale) produced
    // exactly round(p * 255) per pixel, because grayscaling equal RGB
    // channels is the identity - so the contours see identical bytes while
    // skipping two canvas copies and a cvtColor. The processor owns (and on
    // destroy() frees) the mat we hand it, so it must not be deleted here.
    // mat.data is a Uint8Array, which wraps instead of clamping, so an
    // unbounded probability (a custom detection head with no sigmoid) is
    // clamped here the way ImageData's Uint8ClampedArray used to.
    const mat = new ip.cv.Mat(height, width, ip.cv.CV_8UC1);
    const matData = mat.data;
    const pixelCount = width * height;
    for (let i = 0; i < pixelCount; i++) {
      const probability = detection[i] || 0;
      matData[i] = Math.round(Math.min(Math.max(probability, 0), 1) * 255);
    }

    const processor = new ip.ImageProcessor(mat);
    try {
      const contours = new ip.Contours(processor.toMat(), {
        mode: ip.cv.RETR_LIST,
        method: ip.cv.CHAIN_APPROX_SIMPLE,
      });

      try {
        const boxes = extractBoxesFromContours(
          contours,
          width,
          height,
          resizeRatio,
          originalWidth,
          originalHeight,
          minBoxAreaOnPadded,
          paddingVertical,
          paddingHorizontal
        );

        this.log(`Found ${boxes.length} potential text boxes (opencv)`);
        return boxes;
      } finally {
        contours.destroy();
      }
    } finally {
      processor.destroy();
    }
  }

  /**
   * Post-process detection using canvas-native region detection
   */
  private postprocessWithCanvasNative(
    canvas: CoreCanvas,
    resizeRatio: number,
    originalWidth: number,
    originalHeight: number,
    minBoxAreaOnPadded: number,
    paddingVertical: number,
    paddingHorizontal: number
  ): DetectedLine[] {
    // Match the OpenCV path: cv.findContours treats any nonzero pixel as
    // foreground, so binarize at >0 instead of >127 - thresholding at 0.5
    // probability erases weak detections the OpenCV engine keeps.
    const processor = this.platform.canvas
      .createProcessor(canvas)
      .grayscale()
      .threshold({ thresh: 0 });

    // Unpadded, so that both engines pad by the same rule.
    const regions = processor.findRegions({
      foreground: "light",
      minArea: minBoxAreaOnPadded,
      thresh: 0,
    });

    const boxes = extractBoxesFromRegions(
      regions,
      canvas.width,
      canvas.height,
      resizeRatio,
      originalWidth,
      originalHeight,
      paddingVertical,
      paddingHorizontal
    );

    this.log(`Found ${boxes.length} potential text boxes (canvas-native)`);
    return boxes;
  }

  /**
   * Debug the detection canvas in binary image format (thresholded)
   */
  private async debugDetectionCanvas(
    canvas: CoreCanvas,
    _width: number,
    _height: number
  ): Promise<void> {
    const dir = this.debugging.debugFolder ?? "";
    await this.platform.saveDebugImage(canvas, "detection-debug", dir);

    this.log(`Probability map visualized and saved to: ${dir}`);
  }

  /**
   * Debug the bounding boxes by drawing a rectangle onto the original image
   */
  private async debugDetectedBoxes(image: ArrayBuffer | CoreCanvas, boxes: Box[]): Promise<void> {
    const source = this.platform.isCanvas(image)
      ? image
      : await this.platform.canvas.prepareCanvas(image);

    // Draw on a copy. The caller's canvas goes on to the recognition stage, and
    // box outlines land in the gaps between words: stroking the source turns
    // debug mode into a different image than the one production reads.
    const canvas = this.platform.createCanvas(source.width, source.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, 0, 0);

    for (const box of boxes) {
      const { x, y, width, height } = box;
      this.platform.canvas.getToolkit().drawLine({
        ctx,
        x,
        y,
        width,
        height,
      });
    }

    const dir = this.debugging.debugFolder ?? "";
    await this.platform.saveDebugImage(canvas, "boxes-debug", dir);

    this.log(`Boxes visualized and saved to: ${dir}`);
  }
}
