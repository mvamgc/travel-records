import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { Duration, Fn, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2';
import { Certificate, CertificateValidation, ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  OriginRequestPolicy,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { AaaaRecord, ARecord, HostedZone, IHostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, CacheControl, ISource, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';
import { EnvironmentConfig } from './config';

export interface WebProps {
  readonly api: HttpApi;
  /** The built PWA. */
  readonly siteDir: string;
  /** A custom domain; without one, the distribution keeps its *.cloudfront.net name. */
  readonly domain?: EnvironmentConfig['domain'];
}

/**
 * Files that name the current build and must never be cached: the shell's
 * entry point, the service worker, the manifest and its icons. Everything
 * else Trunk writes has a content hash in its name.
 */
const UNHASHED_FILES = ['index.html', 'sw.js', 'manifest.webmanifest', 'icons/*'];

/** One CloudFront origin for the PWA and the API (ADR-0005 decision 5). */
export class Web extends Construct {
  readonly distribution: Distribution;
  /** Where users open the app: the custom domain if there is one, otherwise the distribution's own name. */
  readonly url: string;

  constructor(scope: Construct, id: string, props: WebProps) {
    super(scope, id);

    const bucket = new Bucket(this, 'Site', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // Holds build output only, which every deploy uploads again.
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // Every app route is the single-page app, so a path whose last segment
    // has no file extension gets index.html.
    const spaRouting = new CloudFrontFunction(this, 'SpaRouting', {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(`function handler(event) {
  var request = event.request;
  var last = request.uri.split('/').pop();
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}`),
    });

    let zone: IHostedZone | undefined;
    let certificate: ICertificate | undefined;
    if (props.domain) {
      // The ID is what finds the zone. Records default to zoneName, so using the
      // domain itself puts them on it, whether it's the zone apex or a subdomain.
      zone = HostedZone.fromHostedZoneAttributes(this, 'HostedZone', {
        hostedZoneId: props.domain.hostedZoneId,
        zoneName: props.domain.name,
      });
      certificate = new Certificate(this, 'HttpsCertificate', {
        domainName: props.domain.name,
        validation: CertificateValidation.fromDns(zone),
      });
    }
    const domainNames: string[] | undefined = props.domain && [props.domain.name];

    // On every response, pages and API alike. The Content Security Policy
    // joins these once Trunk's inline loader script has a hash or a nonce.
    const securityHeaders = new ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: `Travel Records ${Stack.of(this).stackName} security headers`,
      securityHeadersBehavior: {
        // The app's origin is HTTPS only, and its local data is tied to it.
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), override: true },
        contentTypeOptions: { override: true },
        // Nothing embeds the app, so no other page can frame it.
        frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
        // Pages never send their address to other sites; a public link's address holds its token.
        referrerPolicy: { referrerPolicy: HeadersReferrerPolicy.NO_REFERRER, override: true },
      },
    });

    this.distribution = new Distribution(this, 'Distribution', {
      comment: `Travel Records ${Stack.of(this).stackName}`,
      defaultRootObject: 'index.html',
      httpVersion: HttpVersion.HTTP2_AND_3,
      domainNames,
      certificate,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: securityHeaders,
        functionAssociations: [{ function: spaRouting, eventType: FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        '/api/*': {
          // apiEndpoint is https://{id}.execute-api.{region}.amazonaws.com
          origin: new HttpOrigin(Fn.select(2, Fn.split('/', props.api.apiEndpoint))),
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          // Everything but Host, which API Gateway needs to be its own name.
          originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeaders,
        },
      },
    });
    this.url = `https://${props.domain?.name ?? this.distribution.distributionDomainName}`;

    if (zone) {
      const target = RecordTarget.fromAlias(new CloudFrontTarget(this.distribution));
      new ARecord(this, 'AliasA', { zone, target });
      new AaaaRecord(this, 'AliasAaaa', { zone, target });
    }

    const site = siteSource(this, props.siteDir);
    // Hashed files never change, so browsers and CloudFront keep them for a year.
    // Old ones stay (no pruning), so a page still running the previous build can load them.
    const assets = new BucketDeployment(this, 'DeployAssets', {
      sources: [site],
      destinationBucket: bucket,
      exclude: UNHASHED_FILES,
      cacheControl: [CacheControl.fromString('public, max-age=31536000, immutable')],
      prune: false,
    });
    // Uploaded after the files they refer to, never cached, and invalidated on every deploy.
    const entry = new BucketDeployment(this, 'DeployEntryFiles', {
      sources: [site],
      destinationBucket: bucket,
      exclude: ['*'],
      include: UNHASHED_FILES,
      cacheControl: [CacheControl.noCache()],
      prune: false,
      distribution: this.distribution,
      distributionPaths: UNHASHED_FILES.map((file) => `/${file}`),
    });
    entry.node.addDependency(assets);
  }
}

/**
 * The built PWA. Synthesizing another stack, such as the CI stack, doesn't
 * need a client build, so a placeholder stands in when this stack isn't
 * being deployed.
 */
function siteSource(scope: Construct, siteDir: string): ISource {
  if (existsSync(path.join(siteDir, 'index.html'))) {
    return Source.asset(siteDir);
  }
  if (Stack.of(scope).bundlingRequired) {
    throw new Error(`No PWA build in ${siteDir}: run "trunk build --release" in crates/client first.`);
  }
  return Source.data('index.html', '<!-- not built -->');
}
