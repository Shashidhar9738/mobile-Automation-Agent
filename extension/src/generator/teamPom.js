'use strict';
/**
 * The team's standard pom.xml (from a team project, given by the user on 2026-12-04), used for every new standard
 * project (D52). It is kept as the team wrote it; only what the generated code needs to build and run is added, each
 * addition marked with a comment "added by Mobile Automation Agent":
 *  - defaults for the -D settings surefire passes on, so "mvn test" works without arguments (the team pom has none);
 *  - allure-testng (the team pom already sets allure.version but had no Allure dependency; the generated code reports to Allure);
 *  - slf4j-simple, a logging binding for the team's slf4j-api 1.7.32 (without one SLF4J logs nothing);
 *  - the agent's self-healing library from lib-repo/ inside the project;
 * and one thing is removed: Lombok was declared twice (1.18.38 and 1.18.32); 1.18.38 is kept.
 */
const TEAM = {
  groupId: 'org.mobileagent.tests',
  javaClient: '8.6.0',
  selenium: '4.13.0',
  testng: '7.8.0',
  allure: '2.24.0',
  slf4j: '1.7.32',
  surefire: '3.0.0-M6',
  compiler: '3.11.0',
  java: 11,
};

/**
 * @param o.artifact   e.g. "contoso-mobile-automation"
 * @param o.env        default environment id, e.g. "qa"
 * @param o.suite      default suite file name in src/test/resources/testngXml, e.g. "ALL.Contoso.xml"
 * @param o.runtime    { groupId, artifactId, version } of the agent's self-healing library
 * @param o.header     first comment line
 */
function teamPom({ artifact, env, suite, runtime, header }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${header} -->
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0
                             http://maven.apache.org/xsd/maven-4.0.0.xsd">

    <modelVersion>4.0.0</modelVersion>

    <groupId>${TEAM.groupId}</groupId>
    <artifactId>${artifact}</artifactId>
    <version>1.0-SNAPSHOT</version>

    <properties>
        <allure.version>${TEAM.allure}</allure.version>
        <lambdatest.tunnel.binary.version>4.0.2</lambdatest.tunnel.binary.version>
        <jacoco.version>0.8.10</jacoco.version>
        <jackson.version>2.17.2</jackson.version>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
        <project.reporting.outputEncoding>UTF-8</project.reporting.outputEncoding>
        <!-- added by Mobile Automation Agent: defaults, so "mvn test" runs without -D settings (override with -Denv=uat etc.) -->
        <testSuiteXml>${suite}</testSuiteXml>
        <env>${env}</env>
        <platform>android</platform>
        <Projectbuild>consumer</Projectbuild>
        <deviceName></deviceName>
        <deviceVersion></deviceVersion>
        <language>en</language>
    </properties>

    <repositories>
        <repository>
            <id>sonatype-snapshots</id>
            <url>https://oss.sonatype.org/content/repositories/snapshots</url>
        </repository>
        <!-- added by Mobile Automation Agent: its self-healing library, kept in lib-repo/ inside this project -->
        <repository>
            <id>project-lib</id>
            <name>Libraries kept inside this project</name>
            <url>file:///\${project.basedir}/lib-repo</url>
        </repository>
    </repositories>

    <build>
        <plugins>

            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-compiler-plugin</artifactId>
                <version>${TEAM.compiler}</version>
                <configuration>
                    <source>${TEAM.java}</source>
                    <target>${TEAM.java}</target>
                </configuration>
            </plugin>

            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-surefire-plugin</artifactId>
                <version>${TEAM.surefire}</version>
                <configuration>
                    <suiteXmlFiles>
                        <suiteXmlFile>./src/test/resources/testngXml/\${testSuiteXml}</suiteXmlFile>
                    </suiteXmlFiles>
                    <systemPropertyVariables>
                        <env>\${env}</env>
                        <platform>\${platform}</platform>
                        <build>\${Projectbuild}</build>
                        <deviceName>\${deviceName}</deviceName>
                        <deviceVersion>\${deviceVersion}</deviceVersion>
                        <language>\${language}</language>
                        <!-- added by Mobile Automation Agent: where the Allure results go -->
                        <allure.results.directory>\${project.build.directory}/allure-results</allure.results.directory>
                    </systemPropertyVariables>
                    <argLine>-Dfile.encoding=UTF-8</argLine>
                </configuration>
            </plugin>

            <plugin>
                <groupId>org.jacoco</groupId>
                <artifactId>jacoco-maven-plugin</artifactId>
                <version>\${jacoco.version}</version>
                <executions>
                    <execution>
                        <id>report</id>
                        <phase>prepare-package</phase>
                        <goals>
                            <goal>prepare-agent</goal>
                            <goal>report</goal>
                        </goals>
                        <configuration>
                            <excludes>
                                <exclude>sun/*</exclude>
                                <exclude>java/*</exclude>
                                <exclude>jdk/internal/*</exclude>
                            </excludes>
                        </configuration>
                    </execution>
                </executions>
            </plugin>

        </plugins>
    </build>

    <dependencies>

        <dependency>
            <groupId>io.appium</groupId>
            <artifactId>java-client</artifactId>
            <version>${TEAM.javaClient}</version>
        </dependency>

        <dependency>
            <groupId>com.browserstack</groupId>
            <artifactId>appiumdriver-framework-core</artifactId>
            <version>0.0.1</version>
        </dependency>

        <dependency>
            <groupId>com.browserstack</groupId>
            <artifactId>browserstack-local-java</artifactId>
            <version>1.0.6</version>
        </dependency>

        <dependency>
            <groupId>org.slf4j</groupId>
            <artifactId>slf4j-api</artifactId>
            <version>${TEAM.slf4j}</version>
        </dependency>

        <!-- added by Mobile Automation Agent: logging binding for slf4j-api (settings in src/test/resources/simplelogger.properties) -->
        <dependency>
            <groupId>org.slf4j</groupId>
            <artifactId>slf4j-simple</artifactId>
            <version>${TEAM.slf4j}</version>
        </dependency>

        <dependency>
            <groupId>com.aventstack</groupId>
            <artifactId>extentreports</artifactId>
            <version>5.0.5</version>
        </dependency>

        <dependency>
            <groupId>com.aventstack</groupId>
            <artifactId>klov-reporter</artifactId>
            <version>5.0.5</version>
        </dependency>

        <dependency>
            <groupId>org.apache.poi</groupId>
            <artifactId>poi-ooxml</artifactId>
            <version>5.0.0</version>
        </dependency>

        <dependency>
            <groupId>c3p0</groupId>
            <artifactId>c3p0</artifactId>
            <version>0.9.1.2</version>
        </dependency>

        <dependency>
            <groupId>org.postgresql</groupId>
            <artifactId>postgresql</artifactId>
            <version>42.6.0</version>
        </dependency>

        <dependency>
            <groupId>com.oracle.database.jdbc</groupId>
            <artifactId>ojdbc8</artifactId>
            <version>23.2.0.0</version>
        </dependency>

        <dependency>
            <groupId>org.seleniumhq.selenium</groupId>
            <artifactId>selenium-java</artifactId>
            <version>${TEAM.selenium}</version>
        </dependency>

        <dependency>
            <groupId>io.github.bonigarcia</groupId>
            <artifactId>webdrivermanager</artifactId>
            <version>4.3.1</version>
        </dependency>

        <dependency>
            <groupId>org.testng</groupId>
            <artifactId>testng</artifactId>
            <version>${TEAM.testng}</version>
        </dependency>

        <!-- added by Mobile Automation Agent: Allure reporting used by the generated code (version from allure.version above) -->
        <dependency>
            <groupId>io.qameta.allure</groupId>
            <artifactId>allure-testng</artifactId>
            <version>\${allure.version}</version>
        </dependency>

        <dependency>
            <groupId>io.rest-assured</groupId>
            <artifactId>rest-assured</artifactId>
            <version>5.4.0</version>
            <scope>test</scope>
        </dependency>

        <dependency>
            <groupId>com.jayway.jsonpath</groupId>
            <artifactId>json-path</artifactId>
            <version>2.7.0</version>
        </dependency>

        <dependency>
            <groupId>org.bytedeco</groupId>
            <artifactId>javacpp</artifactId>
            <version>1.5.5</version>
        </dependency>

        <dependency>
            <groupId>org.bytedeco</groupId>
            <artifactId>tesseract</artifactId>
            <version>4.1.1-1.5.5</version>
        </dependency>

        <dependency>
            <groupId>org.bytedeco.javacpp-presets</groupId>
            <artifactId>tesseract-platform</artifactId>
            <version>4.0.0-1.4.4</version>
        </dependency>

        <dependency>
            <groupId>com.google.guava</groupId>
            <artifactId>guava</artifactId>
            <version>31.0.1-jre</version>
        </dependency>

        <dependency>
            <groupId>com.jcraft</groupId>
            <artifactId>jsch</artifactId>
            <version>0.1.55</version>
            <scope>test</scope>
        </dependency>

        <dependency>
            <groupId>commons-io</groupId>
            <artifactId>commons-io</artifactId>
            <version>2.5</version>
            <scope>test</scope>
        </dependency>

        <dependency>
            <groupId>com.fasterxml.jackson.core</groupId>
            <artifactId>jackson-databind</artifactId>
            <version>\${jackson.version}</version>
        </dependency>

        <dependency>
            <groupId>com.github.javafaker</groupId>
            <artifactId>javafaker</artifactId>
            <version>1.0.2</version>
        </dependency>

        <!-- Lombok once (the team pom declared it twice: 1.18.38 and 1.18.32) -->
        <dependency>
            <groupId>org.projectlombok</groupId>
            <artifactId>lombok</artifactId>
            <version>1.18.38</version>
            <scope>provided</scope>
        </dependency>

        <dependency>
            <groupId>org.apache.httpcomponents.client5</groupId>
            <artifactId>httpclient5</artifactId>
            <version>5.1</version>
            <scope>test</scope>
        </dependency>

        <dependency>
            <groupId>com.github.lambdatest</groupId>
            <artifactId>lambdatest-tunnel-binary</artifactId>
            <version>\${lambdatest.tunnel.binary.version}</version>
        </dependency>

        <dependency>
            <groupId>org.aspectj</groupId>
            <artifactId>aspectjweaver</artifactId>
            <version>1.9.19</version>
        </dependency>

        <dependency>
            <groupId>org.jsoup</groupId>
            <artifactId>jsoup</artifactId>
            <version>1.21.1</version>
        </dependency>

        <!-- added by Mobile Automation Agent: self-healing library (from lib-repo/ above) -->
        <dependency>
            <groupId>${runtime.groupId}</groupId>
            <artifactId>${runtime.artifactId}</artifactId>
            <version>${runtime.version}</version>
        </dependency>

    </dependencies>
</project>
`;
}

module.exports = { teamPom, TEAM };
