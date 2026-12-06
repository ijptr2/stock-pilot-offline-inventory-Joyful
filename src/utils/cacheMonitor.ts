// Cache monitoring utility for security and performance tracking
import { cache } from './cache';

interface CacheMetrics {
  hits: number;
  misses: number;
  securityBlocks: number;
  tamperDetections: number;
  lastReset: Date;
}

class CacheMonitor {
  private metrics: CacheMetrics = {
    hits: 0,
    misses: 0,
    securityBlocks: 0,
    tamperDetections: 0,
    lastReset: new Date()
  };

  private securityAlerts: string[] = [];

  // Track cache hit
  recordHit(): void {
    this.metrics.hits++;
  }

  // Track cache miss
  recordMiss(): void {
    this.metrics.misses++;
  }

  // Track security block
  recordSecurityBlock(reason: string): void {
    this.metrics.securityBlocks++;
    this.addSecurityAlert(`Security block: ${reason}`);
  }

  // Track tamper detection
  recordTamperDetection(key: string): void {
    this.metrics.tamperDetections++;
    this.addSecurityAlert(`Tamper detection: ${key}`);
  }

  // Add security alert
  private addSecurityAlert(alert: string): void {
    this.securityAlerts.push(`${new Date().toISOString()}: ${alert}`);
    
    // Keep only last 50 alerts
    if (this.securityAlerts.length > 50) {
      this.securityAlerts = this.securityAlerts.slice(-50);
    }

    // Log to console for monitoring
    console.warn(`Security Alert: ${alert}`);
  }

  // Get cache performance metrics
  getMetrics(): CacheMetrics & { hitRate: number; securityAlerts: string[] } {
    const totalRequests = this.metrics.hits + this.metrics.misses;
    const hitRate = totalRequests > 0 ? (this.metrics.hits / totalRequests) * 100 : 0;

    return {
      ...this.metrics,
      hitRate: Math.round(hitRate * 100) / 100,
      securityAlerts: [...this.securityAlerts]
    };
  }

  // Get cache statistics
  getCacheStats() {
    return cache.getStats();
  }

  // Reset metrics
  resetMetrics(): void {
    this.metrics = {
      hits: 0,
      misses: 0,
      securityBlocks: 0,
      tamperDetections: 0,
      lastReset: new Date()
    };
    this.securityAlerts = [];
  }

  // Generate security report
  generateSecurityReport(): string {
    const metrics = this.getMetrics();
    const cacheStats = this.getCacheStats();
    
    return `
Cache Security Report
====================
Generated: ${new Date().toISOString()}

Performance Metrics:
- Cache Hit Rate: ${metrics.hitRate}%
- Total Requests: ${metrics.hits + metrics.misses}
- Cache Hits: ${metrics.hits}
- Cache Misses: ${metrics.misses}

Security Metrics:
- Security Blocks: ${metrics.securityBlocks}
- Tamper Detections: ${metrics.tamperDetections}
- Security Alerts: ${metrics.securityAlerts.length}

Cache Statistics:
- Cache Size: ${cacheStats.size}
- Cache Sets: ${cacheStats.sets}
- Cache Deletes: ${cacheStats.deletes}

Recent Security Alerts:
${metrics.securityAlerts.slice(-10).join('\n')}
    `.trim();
  }

  // Check for potential security issues
  checkSecurityIssues(): string[] {
    const issues: string[] = [];
    const metrics = this.getMetrics();

    // High tamper detection rate
    if (metrics.tamperDetections > 5) {
      issues.push('High tamper detection rate - possible security breach');
    }

    // High security block rate
    if (metrics.securityBlocks > 10) {
      issues.push('High security block rate - possible attack attempt');
    }

    // Low cache hit rate (might indicate cache bypassing)
    if (metrics.hitRate < 20 && (metrics.hits + metrics.misses) > 50) {
      issues.push('Low cache hit rate - possible cache bypassing');
    }

    return issues;
  }
}

// Create singleton instance
export const cacheMonitor = new CacheMonitor();

// Export for debugging (remove in production)
if (typeof window !== 'undefined') {
  (window as any).cacheMonitor = cacheMonitor;
  (window as any).cache = cache;
} 