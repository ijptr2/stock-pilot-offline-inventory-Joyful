// Performance optimization utilities for better INP scores

// Debounce function for expensive operations
export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout;
  return (...args: Parameters<T>) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

// Throttle function for frequent events
export function throttle<T extends (...args: any[]) => any>(
  func: T,
  limit: number
): (...args: Parameters<T>) => void {
  let inThrottle: boolean;
  return (...args: Parameters<T>) => {
    if (!inThrottle) {
      func(...args);
      inThrottle = true;
      setTimeout(() => (inThrottle = false), limit);
    }
  };
}

// Memoization helper for expensive calculations
export function memoize<T extends (...args: any[]) => any>(
  func: T,
  getKey?: (...args: Parameters<T>) => string
): T {
  const cache = new Map<string, ReturnType<T>>();
  
  return ((...args: Parameters<T>) => {
    const key = getKey ? getKey(...args) : JSON.stringify(args);
    
    if (cache.has(key)) {
      return cache.get(key);
    }
    
    const result = func(...args);
    cache.set(key, result);
    return result;
  }) as T;
}

// Batch state updates to reduce re-renders
export function batchStateUpdates<T>(
  setState: React.Dispatch<React.SetStateAction<T>>,
  updates: Array<Partial<T>>
): void {
  setState(prevState => {
    let newState = { ...prevState };
    updates.forEach(update => {
      newState = { ...newState, ...update };
    });
    return newState;
  });
}

// Optimize scroll events
export function createOptimizedScrollHandler(
  handler: (event: Event) => void,
  options: { throttle?: number; passive?: boolean } = {}
): (event: Event) => void {
  const { throttle: throttleMs = 16, passive = true } = options;
  const throttledHandler = throttle(handler, throttleMs);
  
  return (event: Event) => {
    if (passive) {
      event.preventDefault = () => {}; // Prevent passive warning
    }
    throttledHandler(event);
  };
}

// Optimize resize events
export function createOptimizedResizeHandler(
  handler: (event: Event) => void,
  options: { debounce?: number; passive?: boolean } = {}
): (event: Event) => void {
  const { debounce: debounceMs = 100, passive = true } = options;
  const debouncedHandler = debounce(handler, debounceMs);
  
  return (event: Event) => {
    if (passive) {
      event.preventDefault = () => {}; // Prevent passive warning
    }
    debouncedHandler(event);
  };
}

// Intersection Observer for lazy loading
export function createIntersectionObserver(
  callback: (entries: IntersectionObserverEntry[]) => void,
  options: IntersectionObserverInit = {}
): IntersectionObserver {
  return new IntersectionObserver(callback, {
    rootMargin: '50px',
    threshold: 0.1,
    ...options
  });
}

// Virtual scrolling helper
export function createVirtualScroller<T>(
  items: T[],
  itemHeight: number,
  containerHeight: number,
  scrollTop: number
): {
  startIndex: number;
  endIndex: number;
  visibleItems: T[];
  totalHeight: number;
} {
  const startIndex = Math.floor(scrollTop / itemHeight);
  const visibleCount = Math.ceil(containerHeight / itemHeight);
  const endIndex = Math.min(startIndex + visibleCount + 1, items.length);
  
  return {
    startIndex,
    endIndex,
    visibleItems: items.slice(startIndex, endIndex),
    totalHeight: items.length * itemHeight
  };
}

// Performance monitoring
export class PerformanceMonitor {
  private static instance: PerformanceMonitor;
  private metrics: Map<string, number[]> = new Map();
  
  static getInstance(): PerformanceMonitor {
    if (!PerformanceMonitor.instance) {
      PerformanceMonitor.instance = new PerformanceMonitor();
    }
    return PerformanceMonitor.instance;
  }
  
  startTimer(name: string): () => void {
    const start = performance.now();
    return () => {
      const duration = performance.now() - start;
      if (!this.metrics.has(name)) {
        this.metrics.set(name, []);
      }
      this.metrics.get(name)!.push(duration);
      
      // Log slow operations
      if (duration > 16) { // 60fps threshold
        console.warn(`Slow operation detected: ${name} took ${duration.toFixed(2)}ms`);
      }
    };
  }
  
  getMetrics(name: string): { avg: number; min: number; max: number; count: number } {
    const values = this.metrics.get(name) || [];
    if (values.length === 0) {
      return { avg: 0, min: 0, max: 0, count: 0 };
    }
    
    const sum = values.reduce((a, b) => a + b, 0);
    return {
      avg: sum / values.length,
      min: Math.min(...values),
      max: Math.max(...values),
      count: values.length
    };
  }
  
  clearMetrics(): void {
    this.metrics.clear();
  }
}

// React-specific performance hooks
export function usePerformanceCallback<T extends (...args: any[]) => any>(
  callback: T,
  deps: React.DependencyList,
  name?: string
): T {
  const monitor = PerformanceMonitor.getInstance();
  
  return React.useCallback((...args: Parameters<T>) => {
    const endTimer = monitor.startTimer(name || 'callback');
    try {
      return callback(...args);
    } finally {
      endTimer();
    }
  }, deps) as T;
}

export function usePerformanceMemo<T>(
  factory: () => T,
  deps: React.DependencyList,
  name?: string
): T {
  const monitor = PerformanceMonitor.getInstance();
  
  return React.useMemo(() => {
    const endTimer = monitor.startTimer(name || 'memo');
    try {
      return factory();
    } finally {
      endTimer();
    }
  }, deps);
}

// Import React for the hooks
import React from 'react'; 