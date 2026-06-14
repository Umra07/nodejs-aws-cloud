import * as cdk from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaNodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import { aws_apigateway as apigateway } from 'aws-cdk-lib';
import { aws_secretsmanager as secretsmanager } from 'aws-cdk-lib';
import * as path from 'path';

export class AwsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const vpc = new ec2.Vpc(this, 'MyVPC', {
      maxAzs: 2,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: 'PublicSubnet',
          subnetType: ec2.SubnetType.PUBLIC,
        },
      ],
    });

    const dbCredentialsSecret = new secretsmanager.Secret(this, 'DBCredentials', {
      secretName: 'CartApiDBCredentials',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: 'postgres' }),
        excludePunctuation: true,
        includeSpace: false,
        generateStringKey: 'password',
      },
    });

    const dbInstance = new rds.DatabaseInstance(this, 'RDSInstance', {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_16,
      }),
      instanceType: ec2.InstanceType.of(
        ec2.InstanceClass.BURSTABLE3,
        ec2.InstanceSize.MICRO,
      ),
      vpc,
      credentials: rds.Credentials.fromSecret(dbCredentialsSecret),
      vpcSubnets: {
        subnetType: ec2.SubnetType.PUBLIC,
      },
      multiAz: false,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      allowMajorVersionUpgrade: false,
      autoMinorVersionUpgrade: true,
      backupRetention: cdk.Duration.days(7),
      deleteAutomatedBackups: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      deletionProtection: false,
    });

    const nestjsAppDir = path.join(__dirname, '../../nodejs-aws-cart-api');

    const lambdaFunction = new lambdaNodejs.NodejsFunction(this, 'LambdaFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: path.join(nestjsAppDir, 'dist/lambda.js'),
      handler: 'handler',
      timeout: cdk.Duration.seconds(30),
      projectRoot: nestjsAppDir,
      depsLockFilePath: path.join(nestjsAppDir, 'package-lock.json'),
      vpc,
      allowPublicSubnet: true,
      securityGroups: [dbInstance.connections.securityGroups[0]],
      environment: {
        DB_HOST: dbInstance.dbInstanceEndpointAddress,
        DB_PORT: dbInstance.dbInstanceEndpointPort,
        DB_NAME: 'postgres',
        DB_USER: dbCredentialsSecret.secretValueFromJson('username').unsafeUnwrap(),
        DB_PASSWORD: dbCredentialsSecret.secretValueFromJson('password').unsafeUnwrap(),
      },
      bundling: {
        commandHooks: {
          beforeBundling(): string[] {
            return [`cd ${nestjsAppDir} && npm run build`];
          },
          beforeInstall(): string[] { return []; },
          afterBundling(): string[] { return []; },
        },
        externalModules: [
          'class-transformer',
          'class-validator',
          '@nestjs/websockets',
          '@nestjs/websockets/socket-module',
          '@nestjs/microservices',
          '@nestjs/microservices/microservices-module',
          'pg-native',
          'expo-sqlite',
        ],
      },
    });

    dbInstance.connections.allowDefaultPortFrom(lambdaFunction);


    const api = new apigateway.RestApi(this, 'NestApi', {
      restApiName: 'Nest Service',
      description: 'This service serves a Nest.js application.',
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: [
          'Content-Type',
          'Authorization',
          'X-Amz-Date',
          'X-Api-Key',
          'X-Amz-Security-Token',
        ],
      },
    });

    const getLambdaIntegration = new apigateway.LambdaIntegration(lambdaFunction);

    api.root.addMethod('ANY', getLambdaIntegration);
    api.root.addProxy({
      defaultIntegration: getLambdaIntegration,
      anyMethod: true,
    });

    new cdk.CfnOutput(this, 'CartApiUrl', {
      value: `${api.url}api`,
      description: 'Paste this into API_PATHS.cart in the frontend',
    });
  }
}
